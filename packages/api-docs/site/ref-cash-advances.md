# cash-advances

9 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/cash-advances`](#get-cash-advances) | `cash-advances:read` |
| [`POST /v1/cash-advances`](#post-cash-advances) | `cash-advances:write` |
| [`GET /v1/cash-advances/summary`](#get-cash-advances-summary) | `cash-advances:read` |
| [`GET /v1/cash-advances/{id}`](#get-cash-advances-id) | `cash-advances:read` |
| [`POST /v1/cash-advances/{id}/submit`](#post-cash-advances-id-submit) | `cash-advances:write` |
| [`POST /v1/cash-advances/{id}/approve`](#post-cash-advances-id-approve) | `cash-advances:approve` |
| [`POST /v1/cash-advances/{id}/return`](#post-cash-advances-id-return) | `cash-advances:approve` |
| [`POST /v1/cash-advances/{id}/movements`](#post-cash-advances-id-movements) | `cash-advances:write` |
| [`POST /v1/cash-advances/{id}/cancel`](#post-cash-advances-id-cancel) | `cash-advances:write` |

## รายการเงินเบิกคนขับ (ใหม่สุดก่อน) — กรองสถานะ/คนขับ/เที่ยว {#get-cash-advances}

`GET /v1/cash-advances`

scope: `cash-advances:read` · operationId: `CashAdvances_list`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |
| `sort` | query |   | `string` ค่า: `-createdAt` | ใหม่สุดก่อน (ค่าเดียว) |
| `status` | query |   | `string` | คั่นด้วย, (PAID, CLEARING, SUBMITTED, CLEARED, CANCELLED) — ไม่ส่ง = ทั้งหมด |
| `driverId` | query |   | `string` | เฉพาะคนขับคนนี้ |
| `tripId` | query |   | `string` | เฉพาะเที่ยวนี้ |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `CashAdvancePageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/cash-advances" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/cash-advances');
```

## บันทึกเบิกเงิน = สร้างเงินเบิก + บันทึกจ่ายให้คนขับ → "เบิกแล้ว" (เลข ADV) {#post-cash-advances}

`POST /v1/cash-advances`

scope: `cash-advances:write` · operationId: `CashAdvances_create`

คนขับของบริษัทเท่านั้น (คนขับรถร่วม → 422 `driver_not_employee`) · ไม่หักค่าเที่ยว (DR-17)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateCashAdvanceDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `driverId` | ใช่ | `string` |   | คนขับของบริษัท (ไม่ใช่คนขับรถร่วม) ที่ใช้งานอยู่ | `drv_…` |
| `tripId` |   | `string` |   | เบิกต่อเที่ยว — ไม่ส่ง = เบิกต่อวัน · เที่ยวต้องยังไม่ยกเลิก | `trp_…` |
| `advanceDate` | ใช่ | `string` |   | วันที่เบิก (YYYY-MM-DD เวลาไทย) | `2026-11-30` |
| `amount` | ใช่ | `string` |   | ยอดเบิก (บาท ทศนิยม ≤ 2 ตำแหน่ง, > 0) | `3000.00` |
| `method` | ใช่ | `string` | ค่า: `CASH`, `TRANSFER` | วิธีจ่าย (เงินสด / โอน) |   |
| `reference` |   | `string` | ยาว ≤ 100 | เลขอ้างอิงการโอน |   |
| `purpose` |   | `string` | ยาว ≤ 200 |   | `ค่าน้ำมัน + ทางด่วน เที่ยวชลบุรี` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `CashAdvanceDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/cash-advances" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"driverId":"drv_…","tripId":"trp_…","advanceDate":"2026-11-30","amount":"3000.00","method":"CASH","purpose":"ค่าน้ำมัน + ทางด่วน เที่ยวชลบุรี"}'
```

```ts
const { data, error } = await tms.POST('/v1/cash-advances', {
  body: {
    "driverId": "drv_…",
    "tripId": "trp_…",
    "advanceDate": "2026-11-30",
    "amount": "3000.00",
    "method": "CASH",
    "purpose": "ค่าน้ำมัน + ทางด่วน เที่ยวชลบุรี"
  },
});
```

## จำนวนต่อสถานะ + ยอดเบิกค้าง (การ์ดสรุปหน้าเงินเบิกคนขับ) {#get-cash-advances-summary}

`GET /v1/cash-advances/summary`

scope: `cash-advances:read` · operationId: `CashAdvances_summary`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `CashAdvanceSummaryDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/cash-advances/summary" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/cash-advances/summary');
```

## GET /v1/cash-advances/{id} {#get-cash-advances-id}

`GET /v1/cash-advances/{id}`

scope: `cash-advances:read` · operationId: `CashAdvances_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `CashAdvanceDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/cash-advances/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/cash-advances/{id}', {
  params: { path: { id: "…" } },
});
```

## ส่งเคลียร์ค่าใช้จ่าย (เบิกแล้ว/รอเคลียร์ → รออนุมัติ) {#post-cash-advances-id-submit}

`POST /v1/cash-advances/{id}/submit`

scope: `cash-advances:write` · operationId: `CashAdvances_submit`

ส่งรายการค่าใช้จ่ายที่กรอกในเว็บทั้งชุด (มี id = แก้ · ไม่มี = เพิ่ม · รายการเดิมที่ไม่ส่งมา = ยกเลิกเก็บประวัติ) · ใบเสร็จไม่บังคับ (ไม่มี = ผู้อนุมัติยืนยันด้วยเหตุผล) · ต้องมีค่าใช้จ่ายอย่างน้อย 1 รายการ

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `SubmitCashAdvanceDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `expenses` | ใช่ | `array<CashAdvanceExpenseInput>` | ≤ 50 รายการ |   |   |
| `expenses[].id` |   | `string` |   | รายการเดิม (แก้ยอด/ใบเสร็จ) — ไม่ส่ง = รายการใหม่ | `cadx_…` |
| `expenses[].category` | ใช่ | `string` | ค่า: `FUEL`, `TOLL`, `PARKING`, `FINE`, `ALLOWANCE`, `OTHER` |   |   |
| `expenses[].amount` | ใช่ | `string` |   | ยอดตามใบเสร็จ (> 0) | `420.00` |
| `expenses[].receiptDocumentId` |   | `string` |   | รูป/ไฟล์ใบเสร็จจาก POST /v1/documents (kind RECEIPT, อัปโหลดเสร็จแล้ว, ยังไม่ผูกกับรายการอื่น) — ไม่มี = "ไม่มีใบเสร็จ" (ผู้อนุมัติยืนยันด้วยเหตุผล) | `doc_…` |
| `expenses[].note` |   | `string` | ยาว ≤ 200 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `CashAdvanceDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/cash-advances/<id>/submit" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"expenses":[{"id":"cadx_…","category":"FUEL","amount":"420.00","receiptDocumentId":"doc_…"}]}'
```

```ts
const { data, error } = await tms.POST('/v1/cash-advances/{id}/submit', {
  params: { path: { id: "…" } },
  body: {
    "expenses": [
      {
        "id": "cadx_…",
        "category": "FUEL",
        "amount": "420.00",
        "receiptDocumentId": "doc_…"
      }
    ]
  },
});
```

## อนุมัติการเคลียร์ (รออนุมัติ → เคลียร์แล้ว) — เหตุผล ≥ 10 ตัวอักษร · ผู้ส่งเคลียร์อนุมัติเองไม่ได้ {#post-cash-advances-id-approve}

`POST /v1/cash-advances/{id}/approve`

scope: `cash-advances:approve` · operationId: `CashAdvances_approve`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `CashAdvanceReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `CashAdvanceDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:approve`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/cash-advances/<id>/approve" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก"}'
```

```ts
const { data, error } = await tms.POST('/v1/cash-advances/{id}/approve', {
  params: { path: { id: "…" } },
  body: {
    "reason": "ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก"
  },
});
```

## ตีกลับให้แก้ (รออนุมัติ → รอเคลียร์) — เหตุผล ≥ 10 ตัวอักษร · ผู้ส่งเคลียร์ตีกลับเองไม่ได้ {#post-cash-advances-id-return}

`POST /v1/cash-advances/{id}/return`

scope: `cash-advances:approve` · operationId: `CashAdvances_returnBack`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `CashAdvanceReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `CashAdvanceDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:approve`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/cash-advances/<id>/return" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก"}'
```

```ts
const { data, error } = await tms.POST('/v1/cash-advances/{id}/return', {
  params: { path: { id: "…" } },
  body: {
    "reason": "ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก"
  },
});
```

## บันทึกรับคืนจากคนขับ (REFUND — คืนบางส่วนได้) / จ่ายเพิ่มให้คนขับ (PAYOUT) {#post-cash-advances-id-movements}

`POST /v1/cash-advances/{id}/movements`

scope: `cash-advances:write` · operationId: `CashAdvances_movement`

รับคืน ≤ ยอดที่คนขับต้องคืน (`amounts.refundDue`) · จ่ายเพิ่มหลังเคลียร์แล้ว ≤ `amounts.topUpDue` · เกิน → 422 พร้อม `due`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `CreateCashAdvanceMovementDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `kind` | ใช่ | `string` | ค่า: `PAYOUT`, `REFUND` | REFUND = คนขับคืนเงิน (คืนบางส่วนได้ ≤ ยอดที่ต้องคืน) · PAYOUT = จ่ายเพิ่มให้คนขับ (หลังเคลียร์แล้ว ≤ ยอดที่ต้องจ่ายเพิ่ม) |   |
| `amount` | ใช่ | `string` |   |   | `140.00` |
| `method` | ใช่ | `string` | ค่า: `CASH`, `TRANSFER` |   |   |
| `paidAt` |   | `string (date-time)` |   | เวลาที่จ่าย/รับเงินจริง — ไม่ส่ง = ตอนนี้ · อนาคตไม่ได้ |   |
| `reference` |   | `string` | ยาว ≤ 100 |   |   |
| `note` |   | `string` | ยาว ≤ 200 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `CashAdvanceDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/cash-advances/<id>/movements" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"kind":"PAYOUT","amount":"140.00","method":"CASH"}'
```

```ts
const { data, error } = await tms.POST('/v1/cash-advances/{id}/movements', {
  params: { path: { id: "…" } },
  body: {
    "kind": "PAYOUT",
    "amount": "140.00",
    "method": "CASH"
  },
});
```

## ยกเลิกเงินเบิกที่บันทึกผิด (เบิกแล้ว/รอเคลียร์ ที่ยังไม่มีค่าใช้จ่าย/การคืน/จ่ายเพิ่ม) — เหตุผล ≥ 10 ตัวอักษร {#post-cash-advances-id-cancel}

`POST /v1/cash-advances/{id}/cancel`

scope: `cash-advances:write` · operationId: `CashAdvances_cancel`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `CashAdvanceReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `CashAdvanceDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`cash-advances:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/cash-advances/<id>/cancel" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก"}'
```

```ts
const { data, error } = await tms.POST('/v1/cash-advances/{id}/cancel', {
  params: { path: { id: "…" } },
  body: {
    "reason": "ตรวจใบเสร็จครบ ยอดตรงกับที่เบิก"
  },
});
```

## Schema ของ response {#schemas}

### CashAdvanceDto {#schema-CashAdvanceDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `cadv_…` |
| `advanceNo` | ใช่ | `string` |   |   | `ADV-2611-0021` |
| `status` | ใช่ | `string` | ค่า: `PAID`, `CLEARING`, `SUBMITTED`, `CLEARED`, `CANCELLED` |   |   |
| `driverId` | ใช่ | `string` |   |   | `drv_…` |
| `driverName` | ใช่ | `string` |   | ชื่อคนขับ ณ วันเบิก | `สมชาย ใจดี` |
| `tripId` | ใช่ | `string` | null ได้ |   | `trp_…` |
| `tripNo` | ใช่ | `string` | null ได้ |   | `TRP-2611-0041` |
| `advanceDate` | ใช่ | `string` |   |   | `2026-11-30` |
| `purpose` | ใช่ | `string` | null ได้ |   |   |
| `amounts` | ใช่ | `CashAdvanceAmountsDto` |   |   |   |
| `missingReceipts` | ใช่ | `number` |   | จำนวนค่าใช้จ่ายที่ยังใช้อยู่ซึ่งไม่มีใบเสร็จ |   |
| `createdAt` | ใช่ | `string (date-time)` |   |   |   |
| `version` | ใช่ | `number` |   |   |   |
| `expenses` | ใช่ | `array<CashAdvanceExpenseDto>` |   | ค่าใช้จ่ายทั้งหมด (รวมที่ถูกแทนที่ VOIDED — เรียงตามเวลาสร้าง) |   |
| `movements` | ใช่ | `array<CashAdvanceMovementDto>` |   |   |   |
| `reviews` | ใช่ | `array<CashAdvanceReviewDto>` |   |   |   |
| `createdByName` | ใช่ | `string` | null ได้ |   |   |
| `submittedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `submittedByName` | ใช่ | `string` | null ได้ |   |   |
| `submittedBySelf` | ใช่ | `boolean` |   | ผู้เรียกคือผู้ส่งเคลียร์รอบล่าสุด (รวม API key ของผู้นั้น) — อนุมัติ/ตีกลับไม่ได้ (maker-checker) · ใช้ซ่อนปุ่มในหน้าเว็บ |   |
| `decidedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `decisionReason` | ใช่ | `string` | null ได้ |   |   |
| `cancelledAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `cancelReason` | ใช่ | `string` | null ได้ |   |   |
| `warnings` | ใช่ | `array<string>` |   | คำเตือน (ไม่บล็อก) — possible_duplicate_fuel = รายการเคลียร์ที่กรอกเองยอด/หมวดเดียวกับบันทึกน้ำมันที่ผูกอยู่ |   |

### CashAdvancePageDto {#schema-CashAdvancePageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<CashAdvanceSummaryRowDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### CashAdvanceSummaryDto {#schema-CashAdvanceSummaryDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `counts` | ใช่ | `CashAdvanceCountsDto` |   | จำนวนต่อสถานะ (0 เมื่อไม่มี) |   |
| `outstandingAmount` | ใช่ | `string` |   | ยอดเบิกค้าง (฿) = Σ ยอดรับของเงินเบิกที่ยังไม่เคลียร์ (เบิกแล้ว + รอเคลียร์ + รออนุมัติ) | `17500.00` |
