# ส่งออกไฟล์ (exports)

5 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/exports/tenant`](#get-exports-tenant) | `export:run` |
| [`POST /v1/exports/tenant`](#post-exports-tenant) | `export:run` |
| [`POST /v1/exports`](#post-exports) | `export:run` |
| [`GET /v1/exports/{id}`](#get-exports-id) | `export:run` |
| [`GET /v1/accounting-exports/summary`](#get-accounting-exports-summary) | `export:run` |

## GET /v1/exports/tenant {#get-exports-tenant}

`GET /v1/exports/tenant`

scope: `export:run` · operationId: `Exports_listTenant`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | งานส่งออกข้อมูลทั้งบริษัทของผู้เรียก 10 งานล่าสุด (เฉพาะ owner) — ไม่มีลิงก์ดาวน์โหลด (ขอที่ `GET /v1/exports/{id}`) | `TenantExportListDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`export:run`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/exports/tenant" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/exports/tenant');
```

## POST /v1/exports/tenant {#post-exports-tenant}

`POST /v1/exports/tenant`

scope: `export:run` · operationId: `Exports_createTenant`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `X-Step-Up` | header |   | `string` | stepUpToken จาก `POST /v1/auth/step-up` (ยืนยัน TOTP อายุ 5 นาที) — ผู้ใช้ต้องส่งเมื่อทุกครั้ง ไม่งั้น 403 `step_up_required` · API key / OAuth client ไม่ต้อง |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `202` | รับงานแล้ว — เฉพาะผู้ใช้บทบาท owner (อื่น ๆ / API key = 403 `permission_denied`) · ไฟล์ zip:.xlsx ต่อตาราง (ข้อมูลหลัก / งานขนส่ง / เอกสารการเงิน / ผู้ใช้) + PDF ของเอกสารที่ออกเลขแล้ว · มีงานที่ยังไม่จบอยู่ = คืนงานเดิม · ดาวน์โหลดผ่าน `GET /v1/exports/{id}` (ไฟล์ใช้ได้ 7 วัน) · tenant ยกเลิกแล้วและเลยวันครบระยะเก็บข้อมูล = 403 `tenant_cancelled` · งานค้างของ owner คนอื่น = 409 `tenant_export_in_progress` (1 งานต่อบริษัท) | `ExportAcceptedDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`export:run`) · ต้องยืนยัน 2FA ซ้ำ (`step_up_required`) เมื่อทุกครั้ง — [permission_denied](errors.md#permission_denied), [step_up_required](errors.md#step_up_required) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/exports/tenant" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)"
```

```ts
const { data, error } = await tms.POST('/v1/exports/tenant');
```

## POST /v1/exports {#post-exports}

`POST /v1/exports`

scope: `export:run` · operationId: `Exports_create`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |
| `X-Step-Up` | header |   | `string` | stepUpToken จาก `POST /v1/auth/step-up` (ยืนยัน TOTP อายุ 5 นาที) — ผู้ใช้ต้องส่งเมื่อส่งออก: ผู้ใช้ทุกครั้ง ยกเว้นเลือกแถวเอง (`ids`) · รายงานและ `accounting-*` ทุกครั้ง ไม่งั้น 403 `step_up_required` · API key / OAuth client ไม่ต้อง |

**Request body** `CreateExportDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `resource` | ใช่ | `string` | ค่า: `orders`, `customers`, `customer-sites`, `carriers`, `vehicles`, `vehicle-documents`, `drivers`, `vehicle-types`, `routes`, `products`, `service-items`, `rate-cards`, `reason-codes`, `unbilled-delivery-orders`, `receivables-aging`, `revenue`, `accounting-sales`, `accounting-receipts`, `accounting-settlements`, `accounting-wht-summary`, `reconcile-period-close` |   | `orders` |
| `format` |   | `string` | ค่า: `xlsx`, `csv`, `pdf` | .xlsx (แนะนำ — เลข 0 นำหน้าไม่หาย) หรือ.csv UTF-8 + BOM · `pdf` (ตาราง A4 ≤ 2,000 แถว) เฉพาะรายงาน — resource `revenue`, `unbilled-delivery-orders`, `receivables-aging`, `reconcile-period-close` (อื่น ๆ = 422) |   |
| `filter` |   | `object` |   | ตัวกรองชุดเดียวกับ query ของ `GET /v1/{resource}` (ค่าเป็น string) — ตรวจกติกาเดียวกัน (field แปลก = 422) · `limit`/`cursor`/`sort`/`fields`/`updatedAfter` ไม่มีผล (ไฟล์มีทุกแถวที่ตรงตัวกรอง) | `{"held":"true","holdReason":"RATE_MISSING"}` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `202` | รับงานแล้ว — ต้องมี `export:run` + สิทธิ์อ่านของรายการนั้น (เช่น `orders:read`, `master:read`) · ไฟล์ไม่เกิน 100000 แถว · คอลัมน์ราคา/การเงินเฉพาะผู้มีสิทธิ์เห็น | `ExportAcceptedDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`export:run`) · ต้องยืนยัน 2FA ซ้ำ (`step_up_required`) เมื่อส่งออก: ผู้ใช้ทุกครั้ง ยกเว้นเลือกแถวเอง (`ids`) · รายงานและ `accounting-*` ทุกครั้ง — [permission_denied](errors.md#permission_denied), [step_up_required](errors.md#step_up_required) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/exports" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"resource":"orders","filter":{"held":"true","holdReason":"RATE_MISSING"}}'
```

```ts
const { data, error } = await tms.POST('/v1/exports', {
  body: {
    "resource": "orders",
    "filter": {
      "held": "true",
      "holdReason": "RATE_MISSING"
    }
  },
});
```

## GET /v1/exports/{id} {#get-exports-id}

`GET /v1/exports/{id}`

scope: `export:run` · operationId: `Exports_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | งานส่งออกของผู้เรียกเท่านั้น (ของคนอื่น = 404) · งานส่งออกข้อมูลทั้งบริษัท: ผู้สั่งต้องยังเป็น owner ณ ตอนขอ (ถูกถอดบทบาทแล้ว = 403 `permission_denied`) | `ExportDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`export:run`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/exports/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/exports/{id}', {
  params: { path: { id: "…" } },
});
```

## จำนวนเอกสาร/แถวของแต่ละชุดก่อนส่งออกให้นักบัญชี {#get-accounting-exports-summary}

`GET /v1/accounting-exports/summary`

scope: `export:run` · operationId: `AccountingExport_summary`

ชุดข้อมูล: **sales** ใบแจ้งหนี้ที่ออกแล้ว (ISSUED / PARTIALLY_PAID / PAID / ADJUSTED — ชุดเดียวกับรายงานรายได้) ตามวันที่ออก · **receipts** การรับชำระ ตามวันที่รับ · **settlements** ใบสำคัญจ่ายรถร่วม PAID ตามวันที่จ่าย · **wht** สรุปหัก ณ ที่จ่าย **ประมาณการ** ต่อคู่ค้า — ผู้รับเหมา: Σ `wht_amount` ที่ตรึงของใบ PAID + ฐานจากผลประมาณการ + แบบ ภ.ง.ด.3/53 ที่ระบบจัดไว้ · ลูกค้า: Σ `wht_amount` ของรับชำระ (ฐาน/แบบยื่นไม่ได้เก็บ = ว่าง) — รวมค่าที่บันทึกไว้เท่านั้น ไม่ใช่แบบ ภ.ง.ด. / 50 ทวิ · แสดงเฉพาะชุดที่มีสิทธิ์อ่าน · **ใบที่ยกเลิก / รับชำระที่กลับรายการ** อยู่ในไฟล์เป็นแถวเอกสารพร้อมสถานะ วันที่ เหตุผล — ยอดตามที่ออกอยู่ในคอลัมน์ "…ที่ยกเลิก/กลับรายการ (ไม่นับรวม)" แยกจากคอลัมน์ยอดปกติ → ผลรวมคอลัมน์ยอดปกติ = เอกสารที่ยังใช้ (ตรงรายงาน) · **เลขบัตรประชาชนรถร่วมบุคคลธรรมดา**: เต็มเฉพาะผู้ใช้ที่มี `pii.national_id:read` (ค่าเริ่ม owner + accounting) และลง audit `export.pii_included` ทุกไฟล์ · ไม่มีสิทธิ์ / API key (เสมอ) = `•••• 1234` · ไฟล์: `POST /v1/exports` `{resource, format: csv|xlsx, filter: {dateFrom, dateTo, template?}}` → แถวเอกสาร 1 แถว + แถวรายการ (ยอดรวมอยู่เฉพาะแถวเอกสาร · CSV = UTF-8 BOM + CRLF เปิดใน Excel อ่านไทยได้)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `dateFrom` | query | ใช่ | `string` | วันแรกของช่วง (วันที่เอกสาร เวลาไทย) — ช่วงยาวสุด 366 วัน |
| `dateTo` | query | ใช่ | `string` | วันสุดท้ายของช่วง (รวมวันนี้) |
| `template` | query |   | `string` | รูปแบบไฟล์ (`templates[].key` จาก summary) — ไม่ส่ง = รูปแบบทั่วไป (layout กลาง: แถวเอกสาร + แถวรายการ) |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `AccountingExportSummaryDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`export:run`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/accounting-exports/summary" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/accounting-exports/summary');
```

## Schema ของ response {#schemas}

### AccountingExportSummaryDto {#schema-AccountingExportSummaryDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `dateFrom` | ใช่ | `string` |   |   | `2026-10-01` |
| `dateTo` | ใช่ | `string` |   |   | `2026-10-31` |
| `datasets` | ใช่ | `array<AccountingExportDatasetDto>` |   | เฉพาะชุดที่ผู้เรียกมีสิทธิ์อ่าน (`invoices:read` / `settlements:read` · wht = อย่างใดอย่างหนึ่ง — มีเฉพาะฝั่งที่อ่านได้) |   |
| `templates` | ใช่ | `array<AccountingExportTemplateDto>` |   |   |   |

### ExportAcceptedDto {#schema-ExportAcceptedDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `job_…` |
| `jobId` | ใช่ | `string` |   |   | `job_…` |
| `statusUrl` | ใช่ | `string` |   |   | `/v1/exports/job_…` |
| `status` | ใช่ | `string` | ค่า: `pending` |   |   |

### ExportDto {#schema-ExportDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `job_…` |
| `resource` | ใช่ | `string` | ค่า: `orders`, `customers`, `customer-sites`, `carriers`, `vehicles`, `vehicle-documents`, `drivers`, `vehicle-types`, `routes`, `products`, `service-items`, `rate-cards`, `reason-codes`, `unbilled-delivery-orders`, `receivables-aging`, `revenue`, `accounting-sales`, `accounting-receipts`, `accounting-settlements`, `accounting-wht-summary`, `reconcile-period-close`, `invoice-run-summary`, `tenant` | `invoice-run-summary` = ไฟล์สรุปรอบวางบิล (สร้างเองเมื่อ `POST /v1/invoice-runs` จบ — `id` = jobId ของรอบ; สั่งผ่าน `POST /exports` ไม่ได้) · `tenant` = ส่งออกข้อมูลทั้งบริษัท (`POST /v1/exports/tenant` — ไฟล์ zip) |   |
| `format` | ใช่ | `string` | ค่า: `xlsx`, `csv`, `pdf`, `zip` |   |   |
| `filter` | ใช่ | `object` |   |   |   |
| `status` | ใช่ | `string` | ค่า: `pending`, `running`, `succeeded`, `failed`, `expired` | expired = ไฟล์เกิน 7 วันแล้ว (ส่งออกใหม่) |   |
| `progress` | ใช่ | `number` | ≥ 0 · ≤ 100 |   |   |
| `rows` | ใช่ | `number` | null ได้ |   |   |
| `fileName` | ใช่ | `string` | null ได้ |   |   |
| `bytes` | ใช่ | `number` | null ได้ |   |   |
| `error` | ใช่ | `ExportErrorDto` | null ได้ |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   |   |   |
| `finishedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `expiresAt` | ใช่ | `string (date-time)` | null ได้ | ไฟล์ดาวน์โหลดได้ถึงเวลานี้ (7 วันหลังเสร็จ) |   |
| `downloadUrl` |   | `string` |   | สถานะ succeeded: ลิงก์ดาวน์โหลด (หมดอายุ 5 นาที — เรียกใหม่ได้) |   |
| `urlExpiresAt` |   | `string (date-time)` |   |   |   |

### TenantExportListDto {#schema-TenantExportListDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<ExportDto>` |   |   |   |
