# work-orders

13 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/work-orders`](#get-work-orders) | `work-orders:read` |
| [`POST /v1/work-orders`](#post-work-orders) | `work-orders:write` |
| [`GET /v1/work-orders/summary`](#get-work-orders-summary) | `work-orders:read` |
| [`GET /v1/work-orders/{id}`](#get-work-orders-id) | `work-orders:read` |
| [`GET /v1/work-orders/{id}/history`](#get-work-orders-id-history) | `work-orders:read` |
| [`POST /v1/work-orders/{id}/approve`](#post-work-orders-id-approve) | `work-orders:approve` |
| [`POST /v1/work-orders/{id}/reject`](#post-work-orders-id-reject) | `work-orders:approve` |
| [`POST /v1/work-orders/{id}/start`](#post-work-orders-id-start) | `work-orders:write` |
| [`POST /v1/work-orders/{id}/complete`](#post-work-orders-id-complete) | `work-orders:write` |
| [`POST /v1/work-orders/{id}/rework`](#post-work-orders-id-rework) | `work-orders:write` |
| [`POST /v1/work-orders/{id}/close`](#post-work-orders-id-close) | `work-orders:write` |
| [`POST /v1/work-orders/{id}/cancel`](#post-work-orders-id-cancel) | `work-orders:write` |
| [`GET /v1/vehicles/{id}/work-orders`](#get-vehicles-id-work-orders) | `work-orders:read` |

## GET /v1/work-orders {#get-work-orders}

`GET /v1/work-orders`

scope: `work-orders:read` · operationId: `WorkOrders_list`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |
| `status` | query |   | `string` | คั่นด้วย, (REPORTED, APPROVED, IN_PROGRESS, DONE, CLOSED, REJECTED, CANCELLED) |
| `workType` | query |   | `string` | คั่นด้วย, (BREAKDOWN, PM, ACCIDENT, INSPECTION, OTHER) |
| `origin` | query |   | `string` | คั่นด้วย, (PM, DRIVER_REPORT, INCIDENT, DVIR, MANUAL) |
| `vehicleId` | query |   | `string` | รถ (`veh_…`) |
| `vendorId` | query |   | `string` | ผู้ขาย / อู่ (`ven_…`) |
| `woNo` | query |   | `string` | ค้นเลข WO (บางส่วน) |
| `plate` | query |   | `string` | ค้นทะเบียน (บางส่วน) |
| `symptom` | query |   | `string` | ค้นอาการ/งาน (บางส่วน) |
| `workshop` | query |   | `string` | ค้นชื่ออู่ (บางส่วน · "ภายใน" = อู่ภายใน) |
| `incidentId` | query |   | `string` | เคสอุบัติเหตุที่ผูก (`inc_…`) · `none` = ใบที่ยังไม่ผูกเคส |
| `period` | query |   | `string` ค่า: `done_month`, `cost_month` | การ์ดของหน้า: done_month = ซ่อมเสร็จเดือนนี้ (DONE/CLOSED ที่ออกจากอู่เดือนนี้ เวลาไทย) · cost_month = ปิดงานเดือนนี้ (ค่าซ่อมเดือนนี้) |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | ใหม่สุดก่อน (วันที่แจ้ง) — กรองสถานะ/ประเภท/ที่มา/รถ/เลข WO/ทะเบียน/อาการ/อู่/การ์ดเดือนนี้ | `WorkOrderPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/work-orders" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/work-orders');
```

## เปิดใบสั่งซ่อม (สถานะ REPORTED = รออนุมัติ) — แจ้งผู้จ่ายงานและผู้อนุมัติ {#post-work-orders}

`POST /v1/work-orders`

scope: `work-orders:write` · operationId: `WorkOrders_create`

รถบริษัทที่ยังไม่ปลดระวางเท่านั้น (รถร่วม → 422 `subcontract_vehicle`) · เลข WO ออกตอนสร้าง · ที่มา MANUAL (หน้าเว็บ)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateWorkOrderDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `vehicleId` | ใช่ | `string` |   | รถบริษัทที่ยังไม่ปลดระวาง | `veh_…` |
| `workType` | ใช่ | `string` | ค่า: `BREAKDOWN`, `PM`, `ACCIDENT`, `INSPECTION`, `OTHER` | ประเภทงาน — หน้าเว็บเลือก PM / BREAKDOWN (แจ้งเสีย) / ACCIDENT (อุบัติเหตุ) |   |
| `symptom` | ใช่ | `string` | ยาว ≤ 1000 · ยาว ≥ 5 |   | `แอร์ไม่เย็น มีแต่ลมร้อน` |
| `priority` |   | `string` | ค่า: `LOW`, `NORMAL`, `URGENT` |   |   |
| `workshopType` |   | `string` | ค่า: `INTERNAL`, `EXTERNAL` · null ได้ | อู่ภายใน / ภายนอก — ไม่ส่ง = เลือกตอนอนุมัติ |   |
| `workshopName` |   | `string` | ยาว ≤ 120 · null ได้ | เลิกใช้ — ใช้ `vendorId` (ทะเบียนผู้ขาย) · ยังรับชื่ออู่ภายนอกแบบพิมพ์เองเพื่อ client เดิม (ไม่ผูกผู้ขาย) |   |
| `vendorId` |   | `string` | null ได้ | อู่ภายนอกจากทะเบียนผู้ขาย (`GET /v1/vendors?workshop=true` — อู่/ร้านยาง/ร้านอะไหล่ ที่ใช้งานอยู่) — ส่ง = อู่ภายนอก | `ven_…` |
| `maintenancePlanId` |   | `string` | null ได้ | เปิดจาก PM ครบกำหนด (งานในแผน PM ของประเภทรถคันนี้) → ที่มา PM · ประเภทงานต้องเป็น PM · รอบนี้มีใบที่ยังไม่ปิดอยู่แล้ว → 409 `pm_already_scheduled` | `mpl_…` |
| `estimatedAmount` |   | `string` | null ได้ | ยอดประเมิน (บาท ทศนิยม 2 ตำแหน่ง · ไม่แยก VAT) | `4500.00` |
| `odometerKm` |   | `number` | null ได้ | เลขไมล์ ณ วันแจ้ง — ไม่ส่ง = เลขไมล์ปัจจุบันของรถ | `182340` |
| `photoDocumentIds` |   | `array<string>` | ≤ 10 รายการ | รูปอาการ (`doc_…` รูปที่อัปโหลดเสร็จแล้ว ยังไม่ผูกกับรายการอื่น) |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/work-orders" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"vehicleId":"veh_…","workType":"BREAKDOWN","symptom":"แอร์ไม่เย็น มีแต่ลมร้อน"}'
```

```ts
const { data, error } = await tms.POST('/v1/work-orders', {
  body: {
    "vehicleId": "veh_…",
    "workType": "BREAKDOWN",
    "symptom": "แอร์ไม่เย็น มีแต่ลมร้อน"
  },
});
```

## GET /v1/work-orders/summary {#get-work-orders-summary}

`GET /v1/work-orders/summary`

scope: `work-orders:read` · operationId: `WorkOrders_summary`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderSummaryDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/work-orders/summary" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/work-orders/summary');
```

## GET /v1/work-orders/{id} {#get-work-orders-id}

`GET /v1/work-orders/{id}`

scope: `work-orders:read` · operationId: `WorkOrders_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/work-orders/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/work-orders/{id}', {
  params: { path: { id: "…" } },
});
```

## GET /v1/work-orders/{id}/history {#get-work-orders-id-history}

`GET /v1/work-orders/{id}/history`

scope: `work-orders:read` · operationId: `WorkOrders_history`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `AuditPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/work-orders/<id>/history" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/work-orders/{id}/history', {
  params: { path: { id: "…" } },
});
```

## อนุมัติ (REPORTED → APPROVED) — เลือกอู่ภายใน/ภายนอก · เหตุผล ≥ 5 ตัวอักษร · ผู้แจ้งเองไม่ได้ {#post-work-orders-id-approve}

`POST /v1/work-orders/{id}/approve`

scope: `work-orders:approve` · operationId: `WorkOrders_approve`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `ApproveWorkOrderDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 5 |   | `ตรวจแล้วตรงกับอาการที่แจ้ง` |
| `workshopType` |   | `string` | ค่า: `INTERNAL`, `EXTERNAL` | อู่ภายใน / ภายนอก — บังคับถ้าใบยังไม่ได้เลือก |   |
| `workshopName` |   | `string` | ยาว ≤ 120 · null ได้ | เลิกใช้ — ใช้ `vendorId` · ยังรับชื่ออู่ภายนอกแบบพิมพ์เองเพื่อ client เดิม |   |
| `vendorId` |   | `string` | null ได้ | อู่ภายนอกจากทะเบียนผู้ขาย (`GET /v1/vendors?workshop=true` — อู่/ร้านยาง/ร้านอะไหล่ ที่ใช้งานอยู่) — ส่ง = อู่ภายนอก | `ven_…` |
| `estimatedAmount` |   | `string` | null ได้ |   | `4500.00` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:approve`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/work-orders/<id>/approve" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"ตรวจแล้วตรงกับอาการที่แจ้ง"}'
```

```ts
const { data, error } = await tms.POST('/v1/work-orders/{id}/approve', {
  params: { path: { id: "…" } },
  body: {
    "reason": "ตรวจแล้วตรงกับอาการที่แจ้ง"
  },
});
```

## ไม่อนุมัติ (REPORTED → REJECTED · ไม่ซ่อม) — เหตุผลมาตรฐานหมวด WORK_ORDER_REJECT + รายละเอียด (รวม ≥ 10 ตัวอักษร) {#post-work-orders-id-reject}

`POST /v1/work-orders/{id}/reject`

scope: `work-orders:approve` · operationId: `WorkOrders_reject`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `RejectWorkOrderDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reasonCodeId` | ใช่ | `string` |   | เหตุผลมาตรฐานหมวด WORK_ORDER_REJECT (`GET /v1/reason-codes?category=WORK_ORDER_REJECT`) | `rsn_…` |
| `note` |   | `string` | ยาว ≤ 500 · null ได้ | รายละเอียด — บังคับเมื่อเหตุผลตั้ง "ต้องมีหมายเหตุ" |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:approve`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/work-orders/<id>/reject" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reasonCodeId":"rsn_…"}'
```

```ts
const { data, error } = await tms.POST('/v1/work-orders/{id}/reject', {
  params: { path: { id: "…" } },
  body: {
    "reasonCodeId": "rsn_…"
  },
});
```

## เริ่มซ่อม / รถเข้าอู่ (APPROVED → IN_PROGRESS) — รถเปลี่ยนเป็น "ซ่อม" {#post-work-orders-id-start}

`POST /v1/work-orders/{id}/start`

scope: `work-orders:write` · operationId: `WorkOrders_start`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/work-orders/<id>/start" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)"
```

```ts
const { data, error } = await tms.POST('/v1/work-orders/{id}/start', {
  params: { path: { id: "…" } },
});
```

## ซ่อมเสร็จ (IN_PROGRESS → DONE) — รถกลับสถานะเดิมเมื่อไม่มีใบอื่นที่ยังซ่อมอยู่ {#post-work-orders-id-complete}

`POST /v1/work-orders/{id}/complete`

scope: `work-orders:write` · operationId: `WorkOrders_complete`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/work-orders/<id>/complete" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)"
```

```ts
const { data, error } = await tms.POST('/v1/work-orders/{id}/complete', {
  params: { path: { id: "…" } },
});
```

## ตรวจรับไม่ผ่าน ส่งกลับซ่อมต่อ (DONE → IN_PROGRESS) — เหตุผล ≥ 10 ตัวอักษร {#post-work-orders-id-rework}

`POST /v1/work-orders/{id}/rework`

scope: `work-orders:write` · operationId: `WorkOrders_rework`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `WorkOrderReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `แจ้งซ้ำกับใบก่อนหน้า ผิดคัน` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/work-orders/<id>/rework" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"แจ้งซ้ำกับใบก่อนหน้า ผิดคัน"}'
```

```ts
const { data, error } = await tms.POST('/v1/work-orders/{id}/rework', {
  params: { path: { id: "…" } },
  body: {
    "reason": "แจ้งซ้ำกับใบก่อนหน้า ผิดคัน"
  },
});
```

## ปิดงาน (DONE → CLOSED · แก้ไม่ได้อีก) — ค่าใช้จ่ายรวมลงต้นทุนรถ (vehicle_cost REPAIR) {#post-work-orders-id-close}

`POST /v1/work-orders/{id}/close`

scope: `work-orders:write` · operationId: `WorkOrders_close`

อู่ภายนอกต้องมีเลขที่ + ไฟล์ใบเสร็จ/ใบแจ้งหนี้อู่ (FLT-083) · ไม่แยก VAT

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `CloseWorkOrderDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `totalAmount` | ใช่ | `string` |   | ค่าใช้จ่ายรวมตามใบเสร็จ/ใบแจ้งหนี้อู่ (บาท · ไม่แยก VAT — OPEN) · 0 = ไม่มีค่าใช้จ่าย | `4820.00` |
| `vendorInvoiceNo` |   | `string` | ยาว ≤ 60 · null ได้ | เลขที่ใบเสร็จ/ใบแจ้งหนี้อู่ — บังคับเมื่ออู่ภายนอก |   |
| `vendorInvoiceDocumentId` |   | `string` | null ได้ | ไฟล์ใบเสร็จอู่ (`doc_…` PDF/รูป) — บังคับเมื่ออู่ภายนอก (FLT-083) |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/work-orders/<id>/close" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"totalAmount":"4820.00"}'
```

```ts
const { data, error } = await tms.POST('/v1/work-orders/{id}/close', {
  params: { path: { id: "…" } },
  body: {
    "totalAmount": "4820.00"
  },
});
```

## ยกเลิก (REPORTED / APPROVED → CANCELLED · แจ้งซ้ำ/ผิดคัน) — เหตุผล ≥ 10 ตัวอักษร {#post-work-orders-id-cancel}

`POST /v1/work-orders/{id}/cancel`

scope: `work-orders:write` · operationId: `WorkOrders_cancel`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `WorkOrderReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `แจ้งซ้ำกับใบก่อนหน้า ผิดคัน` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `WorkOrderDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/work-orders/<id>/cancel" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"แจ้งซ้ำกับใบก่อนหน้า ผิดคัน"}'
```

```ts
const { data, error } = await tms.POST('/v1/work-orders/{id}/cancel', {
  params: { path: { id: "…" } },
  body: {
    "reason": "แจ้งซ้ำกับใบก่อนหน้า ผิดคัน"
  },
});
```

## GET /v1/vehicles/{id}/work-orders {#get-vehicles-id-work-orders}

`GET /v1/vehicles/{id}/work-orders`

scope: `work-orders:read` · operationId: `VehicleWorkOrders_list`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` | id ของ resource หรือ `ext:{externalId}` (เลขของระบบต้นทาง — ASCII ที่พิมพ์ได้ 1–100 ตัว; ไม่พบ/ผิดรูปแบบ = 404) |
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |
| `status` | query |   | `string` | คั่นด้วย, (REPORTED, APPROVED, IN_PROGRESS, DONE, CLOSED, REJECTED, CANCELLED) |
| `workType` | query |   | `string` | คั่นด้วย, (BREAKDOWN, PM, ACCIDENT, INSPECTION, OTHER) |
| `origin` | query |   | `string` | คั่นด้วย, (PM, DRIVER_REPORT, INCIDENT, DVIR, MANUAL) |
| `vendorId` | query |   | `string` | ผู้ขาย / อู่ (`ven_…`) |
| `woNo` | query |   | `string` | ค้นเลข WO (บางส่วน) |
| `plate` | query |   | `string` | ค้นทะเบียน (บางส่วน) |
| `symptom` | query |   | `string` | ค้นอาการ/งาน (บางส่วน) |
| `workshop` | query |   | `string` | ค้นชื่ออู่ (บางส่วน · "ภายใน" = อู่ภายใน) |
| `incidentId` | query |   | `string` | เคสอุบัติเหตุที่ผูก (`inc_…`) · `none` = ใบที่ยังไม่ผูกเคส |
| `period` | query |   | `string` ค่า: `done_month`, `cost_month` | การ์ดของหน้า: done_month = ซ่อมเสร็จเดือนนี้ (DONE/CLOSED ที่ออกจากอู่เดือนนี้ เวลาไทย) · cost_month = ปิดงานเดือนนี้ (ค่าซ่อมเดือนนี้) |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | ใบสั่งซ่อมของรถคันนี้ ใหม่สุดก่อน | `WorkOrderPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบสั่งซ่อม (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/vehicles/<id>/work-orders" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/vehicles/{id}/work-orders', {
  params: { path: { id: "…" } },
});
```

## Schema ของ response {#schemas}

### AuditPageDto {#schema-AuditPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<AuditEntryDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### WorkOrderDto {#schema-WorkOrderDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `wo_…` |
| `woNo` | ใช่ | `string` |   |   | `WO-2611-0012` |
| `vehicle` | ใช่ | `WorkOrderVehicleDto` |   |   |   |
| `status` | ใช่ | `string` | ค่า: `REPORTED`, `APPROVED`, `IN_PROGRESS`, `DONE`, `CLOSED`, `REJECTED`, `CANCELLED` |   |   |
| `origin` | ใช่ | `string` | ค่า: `PM`, `DRIVER_REPORT`, `INCIDENT`, `DVIR`, `MANUAL` |   |   |
| `workType` | ใช่ | `string` | ค่า: `BREAKDOWN`, `PM`, `ACCIDENT`, `INSPECTION`, `OTHER` |   |   |
| `incidentId` | ใช่ | `string` | null ได้ | เคสอุบัติเหตุที่ผูก | `inc_…` |
| `incidentNo` | ใช่ | `string` | null ได้ |   | `ACC-2611-0007` |
| `dvirReportId` | ใช่ | `string` | null ได้ | ใบตรวจรถก่อนออกใบแรกที่ผูกกับใบนี้ · รูปข้อบกพร่องที่อัปโหลดเสร็จของทุกใบตรวจที่ผูกรวมอยู่ใน `photos` | `dvir_…` |
| `priority` | ใช่ | `string` | ค่า: `LOW`, `NORMAL`, `URGENT` |   |   |
| `symptom` | ใช่ | `string` |   |   |   |
| `photos` | ใช่ | `array<WorkOrderFileDto>` |   | รูปอาการ (จากคนขับ/ผู้แจ้ง) |   |
| `reportedVia` | ใช่ | `string` | ค่า: `APP`, `LINK`, `WEB` · null ได้ |   |   |
| `reportedAt` | ใช่ | `string (date-time)` |   |   |   |
| `reportedBy` | ใช่ | `WorkOrderPersonDto` | null ได้ | ผู้แจ้ง (ผู้ใช้) |   |
| `reportedByDriver` | ใช่ | `WorkOrderPersonDto` | null ได้ | คนขับที่แจ้ง (แอป/ลิงก์) |   |
| `workshopType` | ใช่ | `string` | ค่า: `INTERNAL`, `EXTERNAL` · null ได้ |   |   |
| `workshopName` | ใช่ | `string` | null ได้ | ชื่ออู่ภายนอก ณ เวลาเลือก (snapshot) — ใบก่อนมีทะเบียนผู้ขาย = ชื่อที่พิมพ์เอง |   |
| `vendor` | ใช่ | `WorkOrderVendorDto` | null ได้ | ผู้ขาย / อู่ภายนอก — null = อู่ภายใน/ยังไม่เลือก/ใบเดิมที่พิมพ์ชื่อเอง |   |
| `maintenancePlan` | ใช่ | `WorkOrderPmPlanDto` | null ได้ | งานในแผน PM ที่เปิดใบนี้ |   |
| `odometerKm` | ใช่ | `number` | null ได้ | เลขไมล์ ณ วันแจ้ง (กม.) |   |
| `estimatedAmount` | ใช่ | `string` | null ได้ |   | `4500.00` |
| `totalAmount` | ใช่ | `string` | null ได้ | ยอดจริงตอนปิดงาน | `4820.00` |
| `actualInAt` | ใช่ | `string (date-time)` | null ได้ | รถเข้าอู่ (เริ่มซ่อม) |   |
| `actualOutAt` | ใช่ | `string (date-time)` | null ได้ | ซ่อมเสร็จ (ออกจากอู่) |   |
| `approvedBy` | ใช่ | `WorkOrderPersonDto` | null ได้ |   |   |
| `approvedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `approvalNote` | ใช่ | `string` | null ได้ | เหตุผลอนุมัติ |   |
| `rejectReason` | ใช่ | `WorkOrderRejectReasonDto` | null ได้ | เหตุผลไม่อนุมัติ (reason_code WORK_ORDER_REJECT — snapshot ณ เวลาเลือก) |   |
| `cancelledReason` | ใช่ | `string` | null ได้ |   |   |
| `vendorInvoiceNo` | ใช่ | `string` | null ได้ |   |   |
| `vendorInvoice` | ใช่ | `WorkOrderFileDto` | null ได้ | ใบเสร็จ/ใบแจ้งหนี้อู่ |   |
| `closedBy` | ใช่ | `WorkOrderPersonDto` | null ได้ |   |   |
| `closedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `actions` | ใช่ | `array<string>` |   | การกระทำที่สถานะนี้ทำได้ — สิทธิ์ของผู้เรียกตรวจแยก |   |
| `version` | ใช่ | `number` |   |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   |   |   |
| `updatedAt` | ใช่ | `string (date-time)` |   |   |   |

### WorkOrderPageDto {#schema-WorkOrderPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<WorkOrderDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### WorkOrderSummaryDto {#schema-WorkOrderSummaryDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `total` | ใช่ | `number` |   |   |   |
| `reported` | ใช่ | `number` |   | REPORTED (รออนุมัติ) |   |
| `approved` | ใช่ | `number` |   |   |   |
| `inProgress` | ใช่ | `number` |   |   |   |
| `done` | ใช่ | `number` |   |   |   |
| `closed` | ใช่ | `number` |   |   |   |
| `rejected` | ใช่ | `number` |   |   |   |
| `cancelled` | ใช่ | `number` |   |   |   |
| `doneThisMonth` | ใช่ | `number` |   | ซ่อมเสร็จเดือนนี้ (DONE/CLOSED ที่ออกจากอู่เดือนนี้ เวลาไทย) |   |
| `costThisMonth` | ใช่ | `string` |   | ค่าซ่อมเดือนนี้ = vehicle_cost หมวด REPAIR จากใบสั่งซ่อมที่ปิดงานเดือนนี้ | `12500.00` |
| `closedThisMonth` | ใช่ | `number` |   | ใบที่ปิดงานเดือนนี้ (ตัวนับของการ์ดค่าซ่อม) |   |
