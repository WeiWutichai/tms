# incidents

12 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/incidents`](#get-incidents) | `incidents:read` |
| [`POST /v1/incidents`](#post-incidents) | `incidents:write` |
| [`GET /v1/incidents/summary`](#get-incidents-summary) | `incidents:read` |
| [`GET /v1/incidents/{id}`](#get-incidents-id) | `incidents:read` |
| [`GET /v1/incidents/{id}/history`](#get-incidents-id-history) | `incidents:read` |
| [`POST /v1/incidents/{id}/file-claim`](#post-incidents-id-file-claim) | `incidents:write` |
| [`POST /v1/incidents/{id}/claim-review`](#post-incidents-id-claim-review) | `incidents:write` |
| [`POST /v1/incidents/{id}/claim-approve`](#post-incidents-id-claim-approve) | `incidents:write` |
| [`POST /v1/incidents/{id}/claim-reject`](#post-incidents-id-claim-reject) | `incidents:write` |
| [`POST /v1/incidents/{id}/claim-pay`](#post-incidents-id-claim-pay) | `incidents:write` |
| [`POST /v1/incidents/{id}/summarize`](#post-incidents-id-summarize) | `incidents:write` |
| [`POST /v1/incidents/{id}/close`](#post-incidents-id-close) | `incidents:write` |

## GET /v1/incidents {#get-incidents}

`GET /v1/incidents`

scope: `incidents:read` · operationId: `Incidents_list`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |
| `stage` | query |   | `string` | ขั้นของเคส คั่นด้วย, (REPORTED, CLAIM_FILED, INSURER_APPROVED, REPAIRING, CLOSED) |
| `status` | query |   | `string` | คั่นด้วย, (OPEN, CLAIMING, CLOSED) |
| `source` | query |   | `string` | คั่นด้วย, (WEB, DRIVER_APP, WORK_ORDER, DVIR) |
| `vehicleId` | query |   | `string` | รถ (`veh_…`) |
| `incidentNo` | query |   | `string` | ค้นเลขเคส (บางส่วน) |
| `plate` | query |   | `string` | ค้นทะเบียน (บางส่วน) |
| `driver` | query |   | `string` | ค้นชื่อคนขับ (บางส่วน) |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | เกิดเหตุล่าสุดก่อน — กรองขั้น/สถานะ/ที่มา/รถ/เลขเคส/ทะเบียน/คนขับ | `IncidentPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/incidents" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/incidents');
```

## แจ้งอุบัติเหตุ (สถานะ OPEN = แจ้งเหตุ) — ที่มา WEB หรือ WORK_ORDER (เมื่อส่ง workOrderId) {#post-incidents}

`POST /v1/incidents`

scope: `incidents:write` · operationId: `Incidents_create`

รูปที่เกิดเหตุอย่างน้อย 1 รูป · เลขเคสออกตอนสร้าง · คู่กรณี 1 ราย (docs `third_party`) · เวลาเกิดเหตุต้องไม่อยู่ในอนาคต

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateIncidentDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `vehicleId` | ใช่ | `string` |   | รถที่เกิดเหตุ (รถบริษัทหรือรถร่วม) | `veh_…` |
| `driverId` |   | `string` | null ได้ |   | `drv_…` |
| `tripId` |   | `string` | null ได้ | เที่ยวที่วิ่งอยู่ | `trp_…` |
| `occurredAt` | ใช่ | `string (date-time)` |   | เวลาเกิดเหตุ (ต้องไม่อยู่ในอนาคต) |   |
| `locationText` | ใช่ | `string` | ยาว ≤ 300 |   | `ถ.บางนา-ตราด กม.42 ขาออก` |
| `lat` |   | `number` | ≥ -90 · ≤ 90 · null ได้ |   |   |
| `lng` |   | `number` | ≥ -180 · ≤ 180 · null ได้ |   |   |
| `incidentType` | ใช่ | `string` | ค่า: `COLLISION`, `THEFT`, `CARGO_DAMAGE`, `BREAKDOWN`, `OTHER` |   |   |
| `severity` |   | `string` | ค่า: `MINOR`, `MODERATE`, `SEVERE`, `INJURY` · null ได้ |   |   |
| `description` | ใช่ | `string` | ยาว ≤ 2000 · ยาว ≥ 10 |   | `เฉี่ยวท้ายรถเก๋ง ไม่มีผู้บาดเจ็บ` |
| `photoDocumentIds` | ใช่ | `array<string>` | ≤ 20 รายการ | รูปที่เกิดเหตุ (`doc_…` รูปที่อัปโหลดเสร็จแล้ว ยังไม่ผูกกับรายการอื่น) อย่างน้อย 1 รูป |   |
| `policeReportNo` |   | `string` | ยาว ≤ 60 · null ได้ | เลขแจ้งความ — บังคับเมื่อ severity = INJURY · กรอกแล้วต้องมี policeStation + policeReportDocumentId | `2611/0457` |
| `policeStation` |   | `string` | ยาว ≤ 120 · null ได้ |   | `บก.ทล.` |
| `policeReportDocumentId` |   | `string` | null ได้ | ใบแจ้งความ (`doc_…` PDF/รูป) — บังคับเมื่อกรอกเลขแจ้งความ |   |
| `thirdParty` |   | `IncidentThirdPartyDto` | null ได้ |   |   |
| `thirdParty.name` | ใช่ | `string` | ยาว ≤ 120 |   | `นางสาวกนกพร ศรีสุข` |
| `thirdParty.phone` |   | `string` | ยาว ≤ 30 · null ได้ |   | `081-555-7110` |
| `thirdParty.plate` |   | `string` | ยาว ≤ 40 · null ได้ |   | `6กข 4410 กทม.` |
| `thirdParty.insurer` |   | `string` | ยาว ≤ 120 · null ได้ |   | `ไทยวิวัฒน์` |
| `thirdParty.policyNo` |   | `string` | ยาว ≤ 60 · null ได้ |   |   |
| `claimDocumentIds` |   | `array<string>` | ≤ 10 รายการ | ใบเคลมจากหน้างาน (`doc_…`) |   |
| `estimatedDamage` |   | `string` | null ได้ |   | `15000.00` |
| `workOrderId` |   | `string` | null ได้ | แจ้งจากใบสั่งซ่อม (ที่มา WORK_ORDER) — ใบประเภทอุบัติเหตุของรถคันเดียวกันที่ยังไม่ผูกเคส · ต้องมี `work-orders:write` | `wo_…` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/incidents" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"vehicleId":"veh_…","occurredAt":"2026-11-20T08:00:00+07:00","locationText":"ถ.บางนา-ตราด กม.42 ขาออก","incidentType":"COLLISION","description":"เฉี่ยวท้ายรถเก๋ง ไม่มีผู้บาดเจ็บ","photoDocumentIds":["string"]}'
```

```ts
const { data, error } = await tms.POST('/v1/incidents', {
  body: {
    "vehicleId": "veh_…",
    "occurredAt": "2026-11-20T08:00:00+07:00",
    "locationText": "ถ.บางนา-ตราด กม.42 ขาออก",
    "incidentType": "COLLISION",
    "description": "เฉี่ยวท้ายรถเก๋ง ไม่มีผู้บาดเจ็บ",
    "photoDocumentIds": [
      "string"
    ]
  },
});
```

## GET /v1/incidents/summary {#get-incidents-summary}

`GET /v1/incidents/summary`

scope: `incidents:read` · operationId: `Incidents_summary`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentSummaryDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/incidents/summary" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/incidents/summary');
```

## GET /v1/incidents/{id} {#get-incidents-id}

`GET /v1/incidents/{id}`

scope: `incidents:read` · operationId: `Incidents_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/incidents/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/incidents/{id}', {
  params: { path: { id: "…" } },
});
```

## GET /v1/incidents/{id}/history {#get-incidents-id-history}

`GET /v1/incidents/{id}/history`

scope: `incidents:read` · operationId: `Incidents_history`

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
| `403` | ไม่มีสิทธิ์ (`incidents:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/incidents/<id>/history" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/incidents/{id}/history', {
  params: { path: { id: "…" } },
});
```

## ยื่นเคลม (เคส OPEN → CLAIMING · เคลม NONE → FILED) — เคลมเดียวต่อเคส (docs) {#post-incidents-id-file-claim}

`POST /v1/incidents/{id}/file-claim`

scope: `incidents:write` · operationId: `Incidents_fileClaim`

เลขกรมธรรม์บังคับเมื่อไม่ใช่ประกันคู่กรณี · เอกสารแนบอย่างน้อย 1 ไฟล์

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `FileIncidentClaimDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `claimType` | ใช่ | `string` | ค่า: `OWN_POLICY`, `THIRD_PARTY`, `CARGO` |   |   |
| `insurer` | ใช่ | `string` | ยาว ≤ 120 |   | `วิริยะประกันภัย` |
| `policyNo` |   | `string` | ยาว ≤ 60 · null ได้ | เลขกรมธรรม์ — บังคับเมื่อไม่ใช่ประกันคู่กรณี |   |
| `insuranceDocumentId` |   | `string` | null ได้ | กรมธรรม์ของรถ (เอกสารรถประเภท INSURANCE/COMPULSORY_ACT) — docs `insurance_document_id` | `vdoc_…` |
| `claimNo` |   | `string` | ยาว ≤ 60 · null ได้ |   |   |
| `filedOn` | ใช่ | `string` |   | วันยื่น (YYYY-MM-DD) | `2026-11-03` |
| `claimAmount` | ใช่ | `string` |   | ยอดเรียกร้อง (บาท) | `48500.00` |
| `deductibleAmount` |   | `string` | null ได้ |   | `5000.00` |
| `documentIds` | ใช่ | `array<string>` | ≤ 10 รายการ | เอกสารแนบ (ใบเคลม ใบเสนอราคาอู่ รูปความเสียหาย — `doc_…`) |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/incidents/<id>/file-claim" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"claimType":"OWN_POLICY","insurer":"วิริยะประกันภัย","filedOn":"2026-11-03","claimAmount":"48500.00","documentIds":["string"]}'
```

```ts
const { data, error } = await tms.POST('/v1/incidents/{id}/file-claim', {
  params: { path: { id: "…" } },
  body: {
    "claimType": "OWN_POLICY",
    "insurer": "วิริยะประกันภัย",
    "filedOn": "2026-11-03",
    "claimAmount": "48500.00",
    "documentIds": [
      "string"
    ]
  },
});
```

## ประกันกำลังพิจารณา / ขอเอกสารเพิ่ม (เคลม FILED → UNDER_REVIEW) {#post-incidents-id-claim-review}

`POST /v1/incidents/{id}/claim-review`

scope: `incidents:write` · operationId: `Incidents_reviewClaim`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/incidents/<id>/claim-review" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)"
```

```ts
const { data, error } = await tms.POST('/v1/incidents/{id}/claim-review', {
  params: { path: { id: "…" } },
});
```

## ประกันอนุมัติ (เคลม FILED / UNDER_REVIEW → APPROVED) — ยอดอนุมัติ ≤ ยอดเรียกร้อง {#post-incidents-id-claim-approve}

`POST /v1/incidents/{id}/claim-approve`

scope: `incidents:write` · operationId: `Incidents_approveClaim`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `ApproveIncidentClaimDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `approvedAmount` | ใช่ | `string` |   |   | `43500.00` |
| `claimNo` | ใช่ | `string` | ยาว ≤ 60 |   | `CL-26-88412` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/incidents/<id>/claim-approve" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"approvedAmount":"43500.00","claimNo":"CL-26-88412"}'
```

```ts
const { data, error } = await tms.POST('/v1/incidents/{id}/claim-approve', {
  params: { path: { id: "…" } },
  body: {
    "approvedAmount": "43500.00",
    "claimNo": "CL-26-88412"
  },
});
```

## ประกันปฏิเสธ (เคลม FILED / UNDER_REVIEW → REJECTED) — เหตุผล ≥ 5 ตัวอักษร {#post-incidents-id-claim-reject}

`POST /v1/incidents/{id}/claim-reject`

scope: `incidents:write` · operationId: `Incidents_rejectClaim`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `RejectIncidentClaimDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 5 |   | `อยู่นอกความคุ้มครอง` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/incidents/<id>/claim-reject" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"อยู่นอกความคุ้มครอง"}'
```

```ts
const { data, error } = await tms.POST('/v1/incidents/{id}/claim-reject', {
  params: { path: { id: "…" } },
  body: {
    "reason": "อยู่นอกความคุ้มครอง"
  },
});
```

## รับเงินเคลมแล้ว (เคลม APPROVED → PAID) {#post-incidents-id-claim-pay}

`POST /v1/incidents/{id}/claim-pay`

scope: `incidents:write` · operationId: `Incidents_payClaim`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `PayIncidentClaimDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `paidAmount` | ใช่ | `string` |   | ยอดที่ได้รับ — มากกว่ายอดอนุมัติได้ | `43500.00` |
| `paidOn` | ใช่ | `string` |   |   | `2026-11-20` |
| `ref` |   | `string` | ยาว ≤ 60 · null ได้ | เลขอ้างอิงการโอน |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/incidents/<id>/claim-pay" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"paidAmount":"43500.00","paidOn":"2026-11-20"}'
```

```ts
const { data, error } = await tms.POST('/v1/incidents/{id}/claim-pay', {
  params: { path: { id: "…" } },
  body: {
    "paidAmount": "43500.00",
    "paidOn": "2026-11-20"
  },
});
```

## บันทึกสรุปผล — ฝ่ายผิด · ส่วนที่เราจ่ายเอง · ผูก/เปิดใบสั่งซ่อม (สถานะเคสไม่เปลี่ยน) {#post-incidents-id-summarize}

`POST /v1/incidents/{id}/summarize`

scope: `incidents:write` · operationId: `Incidents_summarize`

เปิดใบสั่งซ่อมใหม่ต้องมีสิทธิ์ `work-orders:write` และเป็นรถบริษัท (รถร่วม → 422 `subcontract_vehicle`)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `SummarizeIncidentDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `atFault` | ใช่ | `string` | ค่า: `US`, `THIRD_PARTY`, `SHARED`, `UNKNOWN` |   |   |
| `ownExpenseAmount` |   | `string` | null ได้ | ส่วนที่เราจ่ายเอง (นอกจากค่าเสียหายส่วนแรก) → vehicle_cost INCIDENT ตอนปิดเคส | `3000.00` |
| `workOrderId` |   | `string` | null ได้ | ผูกใบสั่งซ่อมที่มีอยู่ (รถคันเดียวกัน ประเภทอุบัติเหตุ ยังไม่ผูกเคส — ไม่ใช่ ACCIDENT → 422 `work_type_mismatch`) · ต้องมี `work-orders:write` | `wo_…` |
| `openWorkOrder` |   | `boolean` |   | เปิดใบสั่งซ่อมใหม่จากเคสนี้ (ที่มา INCIDENT · ประเภทอุบัติเหตุ · รถบริษัทเท่านั้น) |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/incidents/<id>/summarize" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"atFault":"US"}'
```

```ts
const { data, error } = await tms.POST('/v1/incidents/{id}/summarize', {
  params: { path: { id: "…" } },
  body: {
    "atFault": "US"
  },
});
```

## ปิดเคส (→ CLOSED · แก้ไม่ได้อีก) — ส่วนที่เราจ่ายเอง + ค่าเสียหายส่วนแรกลงต้นทุนรถ (vehicle_cost INCIDENT) {#post-incidents-id-close}

`POST /v1/incidents/{id}/close`

scope: `incidents:write` · operationId: `Incidents_close`

ต้องระบุฝ่ายผิด · เคลมไม่ค้าง (409 `claim_pending`) · ใบสั่งซ่อมที่ผูกจบแล้ว (409 `work_order_open`) FLT-206

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `CloseIncidentDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `atFault` | ใช่ | `string` | ค่า: `US`, `THIRD_PARTY`, `SHARED`, `UNKNOWN` |   |   |
| `ownExpenseAmount` |   | `string` | null ได้ | ส่วนที่เราจ่ายเอง (นอกจากค่าเสียหายส่วนแรก) → vehicle_cost INCIDENT ตอนปิดเคส | `3000.00` |
| `workOrderId` |   | `string` | null ได้ | ผูกใบสั่งซ่อมที่มีอยู่ (รถคันเดียวกัน ประเภทอุบัติเหตุ ยังไม่ผูกเคส — ไม่ใช่ ACCIDENT → 422 `work_type_mismatch`) · ต้องมี `work-orders:write` | `wo_…` |
| `openWorkOrder` |   | `boolean` |   | เปิดใบสั่งซ่อมใหม่จากเคสนี้ (ที่มา INCIDENT · ประเภทอุบัติเหตุ · รถบริษัทเท่านั้น) |   |
| `note` |   | `string` | ยาว ≤ 500 · null ได้ | หมายเหตุปิดเคส (ลงเป็นเหตุผลใน audit) — บังคับ ≥ 5 ตัวอักษรเมื่อเคสไม่มีเคลมและไม่มีใบสั่งซ่อม (แจ้งผิด/ไม่ดำเนินการต่อ) |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `IncidentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`incidents:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเคสอุบัติเหตุ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/incidents/<id>/close" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"atFault":"US"}'
```

```ts
const { data, error } = await tms.POST('/v1/incidents/{id}/close', {
  params: { path: { id: "…" } },
  body: {
    "atFault": "US"
  },
});
```

## Schema ของ response {#schemas}

### AuditPageDto {#schema-AuditPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<AuditEntryDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### IncidentDto {#schema-IncidentDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `inc_…` |
| `incidentNo` | ใช่ | `string` |   |   | `ACC-2611-0007` |
| `status` | ใช่ | `string` | ค่า: `OPEN`, `CLAIMING`, `CLOSED` |   |   |
| `stage` | ใช่ | `string` | ค่า: `REPORTED`, `CLAIM_FILED`, `INSURER_APPROVED`, `REPAIRING`, `CLOSED` | ขั้นของเคสที่แสดง (คำนวณจาก status + claim.status + ใบสั่งซ่อมที่กำลังซ่อม) |   |
| `source` | ใช่ | `string` | ค่า: `WEB`, `DRIVER_APP`, `WORK_ORDER`, `DVIR` |   |   |
| `vehicle` | ใช่ | `IncidentVehicleDto` |   |   |   |
| `driver` | ใช่ | `IncidentPersonDto` | null ได้ |   |   |
| `trip` | ใช่ | `IncidentRefDto` | null ได้ | เที่ยว (`trp_…` + เลขเที่ยว) |   |
| `occurredAt` | ใช่ | `string (date-time)` |   |   |   |
| `locationText` | ใช่ | `string` |   |   |   |
| `lat` | ใช่ | `number` | null ได้ |   |   |
| `lng` | ใช่ | `number` | null ได้ |   |   |
| `incidentType` | ใช่ | `string` | ค่า: `COLLISION`, `THEFT`, `CARGO_DAMAGE`, `BREAKDOWN`, `OTHER` |   |   |
| `severity` | ใช่ | `string` | ค่า: `MINOR`, `MODERATE`, `SEVERE`, `INJURY` · null ได้ |   |   |
| `description` | ใช่ | `string` |   |   |   |
| `photos` | ใช่ | `array<IncidentFileDto>` |   |   |   |
| `policeReportNo` | ใช่ | `string` | null ได้ |   |   |
| `policeStation` | ใช่ | `string` | null ได้ |   |   |
| `policeReport` | ใช่ | `IncidentFileDto` | null ได้ |   |   |
| `thirdParty` | ใช่ | `IncidentThirdPartyDto` | null ได้ |   |   |
| `atFault` | ใช่ | `string` | ค่า: `US`, `THIRD_PARTY`, `SHARED`, `UNKNOWN` · null ได้ |   |   |
| `claim` | ใช่ | `IncidentClaimDto` |   |   |   |
| `estimatedDamage` | ใช่ | `string` | null ได้ |   |   |
| `ownExpenseAmount` | ใช่ | `string` | null ได้ | ส่วนที่เราจ่ายเอง (ไม่รวมค่าเสียหายส่วนแรก) |   |
| `workOrders` | ใช่ | `array<IncidentWorkOrderRefDto>` |   | ใบสั่งซ่อมที่ผูก (ใหม่สุดก่อน) |   |
| `reportedBy` | ใช่ | `IncidentPersonDto` | null ได้ | ผู้บันทึก (ผู้ใช้) |   |
| `closedBy` | ใช่ | `IncidentPersonDto` | null ได้ |   |   |
| `closedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `closeNote` | ใช่ | `string` | null ได้ |   |   |
| `actions` | ใช่ | `array<string>` |   | การกระทำที่สถานะนี้ทำได้ — สิทธิ์ของผู้เรียกตรวจแยก |   |
| `warnings` | ใช่ | `array<IncidentWarningDto>` |   | คำเตือน (ไม่บล็อก) — ว่าง = ไม่มี |   |
| `version` | ใช่ | `number` |   |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   | เวลาที่ระบบรับ (receivedAt) |   |
| `updatedAt` | ใช่ | `string (date-time)` |   |   |   |

### IncidentPageDto {#schema-IncidentPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<IncidentDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### IncidentSummaryDto {#schema-IncidentSummaryDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `total` | ใช่ | `number` |   |   |   |
| `open` | ใช่ | `number` |   | เคสเปิดอยู่ (ยังไม่ปิด) |   |
| `reported` | ใช่ | `number` |   |   |   |
| `claimFiled` | ใช่ | `number` |   |   |   |
| `insurerApproved` | ใช่ | `number` |   |   |   |
| `repairing` | ใช่ | `number` |   |   |   |
| `closed` | ใช่ | `number` |   |   |   |
| `claimAmount` | ใช่ | `string` |   | ยอดเรียกร้องรวม (ทุกเคส) | `103500.00` |
| `insurerPaid` | ใช่ | `string` |   | ได้รับจากประกันรวม | `22000.00` |
| `ownExpense` | ใช่ | `string` |   | ส่วนที่เราจ่ายเอง (ส่วนที่เราจ่ายเอง + ค่าเสียหายส่วนแรก) ของเคสที่ปิดแล้ว = vehicle_cost INCIDENT | `5000.00` |
