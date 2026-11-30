# dvir

8 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/dvir-reports`](#get-dvir-reports) | `work-orders:read` |
| [`POST /v1/dvir-reports`](#post-dvir-reports) | `work-orders:write` |
| [`GET /v1/dvir-reports/daily`](#get-dvir-reports-daily) | `work-orders:read` |
| [`GET /v1/dvir-reports/template`](#get-dvir-reports-template) | `work-orders:read` |
| [`GET /v1/dvir-reports/{id}`](#get-dvir-reports-id) | `work-orders:read` |
| [`GET /v1/dvir-reports/{id}/history`](#get-dvir-reports-id-history) | `work-orders:read` |
| [`POST /v1/dvir-reports/{id}/work-order`](#post-dvir-reports-id-work-order) | `work-orders:write` |
| [`POST /v1/dvir-reports/{id}/override`](#post-dvir-reports-id-override) | `work-orders:write` |

## GET /v1/dvir-reports {#get-dvir-reports}

`GET /v1/dvir-reports`

scope: `work-orders:read` · operationId: `Dvir_list`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |
| `vehicleId` | query |   | `string` | รถ (`veh_…`) |
| `driverId` | query |   | `string` | คนขับ (`drv_…`) |
| `result` | query |   | `string` | คั่นด้วย, (PASS, PASS_WITH_DEFECTS, FAIL) |
| `from` | query |   | `string` | ตรวจตั้งแต่วันที่ (YYYY-MM-DD เวลาไทย) |
| `to` | query |   | `string` | ตรวจถึงวันที่ (YYYY-MM-DD เวลาไทย รวมวันนั้น) |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | ตรวจล่าสุดก่อน — กรองรถ/คนขับ/ผล/ช่วงวันที่ | `DvirPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/dvir-reports" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/dvir-reports');
```

## บันทึกผลตรวจแทนคนขับ (ช่องทาง WEB — รถที่คนขับไม่มีแอป) {#post-dvir-reports}

`POST /v1/dvir-reports`

scope: `work-orders:write` · operationId: `Dvir_create`

ส่งครบทุกข้อของ checklist · ไม่ผ่าน = หมายเหตุ + รูป ≥ 1 · เลขไมล์ผิดลำดับเวลา = เก็บพร้อมธง `odometerFlag` (ไม่ลงประวัติเลขไมล์) · ข้อวิกฤตไม่ผ่าน → ใบสั่งซ่อม REPORTED อัตโนมัติ (ไม่บล็อกการออกรถ) · `clientEventId` ซ้ำ = ใบเดิม (200)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateDvirReportDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `clientEventId` |   | `string (uuid)` |   | id ฝั่งผู้ส่ง — ส่งซ้ำได้ใบเดิม (ไม่ส่ง = ระบบสร้างให้; ใช้ Idempotency-Key กันกดซ้ำ) |   |
| `vehicleId` | ใช่ | `string` |   | รถบริษัทที่ยังไม่ปลดระวาง | `veh_…` |
| `driverId` | ใช่ | `string` |   | คนขับผู้ตรวจ | `drv_…` |
| `tripId` |   | `string` | null ได้ |   | `trp_…` |
| `inspectionType` |   | `string` | ค่า: `PRE_TRIP`, `POST_TRIP` |   |   |
| `inspectedAt` |   | `string (date-time)` |   | เวลาตรวจ (occurredAt — ไม่ส่ง = เวลาที่รับ · ห้ามอนาคต) |   |
| `odometerKm` | ใช่ | `number` |   | เลขไมล์ (กม.) — บังคับ · ผิดลำดับเวลา = เก็บใบพร้อมธง `odometerFlag` + `warnings[]` ไม่ลงประวัติเลขไมล์ | `182450` |
| `lat` |   | `number` | null ได้ |   |   |
| `lng` |   | `number` | null ได้ |   |   |
| `items` | ใช่ | `array<DvirItemInputDto>` |   |   |   |
| `items[].itemCode` | ใช่ | `string` |   | รหัสข้อจาก checklist (`GET /v1/dvir-reports/template`) | `BRAKES` |
| `items[].status` | ใช่ | `string` | ค่า: `PASS`, `FAIL`, `NA` |   |   |
| `items[].note` |   | `string` | ยาว ≤ 500 · null ได้ | บังคับเมื่อ FAIL |   |
| `items[].photoDocumentIds` |   | `array<string>` |   | รูปข้อบกพร่อง — บังคับ ≥ 1 เมื่อ FAIL (อัปโหลดผ่าน POST /v1/documents kind POD_PHOTO) | `["doc_…"]` |
| `signatureDocumentId` |   | `string` | null ได้ |   | `doc_…` |
| `overrideReason` |   | `string` | null ได้ | เหตุผลเริ่มงานทั้งที่ผล FAIL · ผลไม่ใช่ FAIL = ไม่เก็บ |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `DvirReportDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/dvir-reports" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"vehicleId":"veh_…","driverId":"drv_…","odometerKm":182450,"items":[{"itemCode":"BRAKES","status":"PASS","photoDocumentIds":["doc_…"]}]}'
```

```ts
const { data, error } = await tms.POST('/v1/dvir-reports', {
  body: {
    "vehicleId": "veh_…",
    "driverId": "drv_…",
    "odometerKm": 182450,
    "items": [
      {
        "itemCode": "BRAKES",
        "status": "PASS",
        "photoDocumentIds": [
          "doc_…"
        ]
      }
    ]
  },
});
```

## ผลตรวจประจำวัน — 1 แถวต่อรถบริษัท (ใบ PRE_TRIP ล่าสุดของวัน หรือยังไม่ตรวจ) + ตัวนับ {#get-dvir-reports-daily}

`GET /v1/dvir-reports/daily`

scope: `work-orders:read` · operationId: `Dvir_daily`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `date` | query |   | `string` | วันที่ (YYYY-MM-DD เวลาไทย) — ไม่ส่ง = วันนี้ |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `DvirDailyDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/dvir-reports/daily" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/dvir-reports/daily');
```

## checklist ของรถ (ตามประเภทรถ → ค่าตั้งบริษัท → ชุดระบบ 10 ข้อ) + templateVersion + requiredToday {#get-dvir-reports-template}

`GET /v1/dvir-reports/template`

scope: `work-orders:read` · operationId: `Dvir_template`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `vehicleId` | query | ใช่ | `string` |   |
| `driverId` | query |   | `string` | คนขับ — ใช้คำนวณ `requiredToday` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `DvirTemplateDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/dvir-reports/template" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/dvir-reports/template');
```

## GET /v1/dvir-reports/{id} {#get-dvir-reports-id}

`GET /v1/dvir-reports/{id}`

scope: `work-orders:read` · operationId: `Dvir_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `DvirReportDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบตรวจรถ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/dvir-reports/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/dvir-reports/{id}', {
  params: { path: { id: "…" } },
});
```

## GET /v1/dvir-reports/{id}/history {#get-dvir-reports-id-history}

`GET /v1/dvir-reports/{id}/history`

scope: `work-orders:read` · operationId: `Dvir_history`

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
| `404` | ไม่พบใบตรวจรถ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/dvir-reports/<id>/history" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/dvir-reports/{id}/history', {
  params: { path: { id: "…" } },
});
```

## เปิดใบสั่งซ่อมจากข้อบกพร่อง (ใบที่มีข้อไม่ผ่านและยังไม่มีใบสั่งซ่อม) — origin DVIR สถานะ REPORTED {#post-dvir-reports-id-work-order}

`POST /v1/dvir-reports/{id}/work-order`

scope: `work-orders:write` · operationId: `Dvir_openWorkOrder`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `OpenDvirWorkOrderDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `note` |   | `string` | ยาว ≤ 1000 · null ได้ | อาการเพิ่มเติม (ไม่ส่ง = สรุปจากข้อที่ไม่ผ่าน) |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `DvirReportDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบตรวจรถ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/dvir-reports/<id>/work-order" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
const { data, error } = await tms.POST('/v1/dvir-reports/{id}/work-order', {
  params: { path: { id: "…" } },
  body: {},
});
```

## อนุญาตออกรถทั้งที่ผลตรวจไม่ผ่าน (FAIL) — เหตุผลบังคับ + audit · ครั้งเดียวต่อใบ {#post-dvir-reports-id-override}

`POST /v1/dvir-reports/{id}/override`

scope: `work-orders:write` · operationId: `Dvir_override`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `OverrideDvirReportDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `DvirReportDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบใบตรวจรถ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/dvir-reports/<id>/override" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"string"}'
```

```ts
const { data, error } = await tms.POST('/v1/dvir-reports/{id}/override', {
  params: { path: { id: "…" } },
  body: {
    "reason": "string"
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

### DvirDailyDto {#schema-DvirDailyDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `date` | ใช่ | `string` |   |   | `2026-12-01` |
| `summary` | ใช่ | `DvirDailySummaryDto` |   |   |   |
| `rows` | ใช่ | `array<DvirDailyRowDto>` |   |   |   |

### DvirPageDto {#schema-DvirPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<DvirReportDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### DvirReportDto {#schema-DvirReportDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `dvir_…` |
| `clientEventId` | ใช่ | `string (uuid)` |   |   |   |
| `vehicle` | ใช่ | `DvirVehicleDto` |   |   |   |
| `driver` | ใช่ | `DvirRefDto` |   |   |   |
| `tripId` | ใช่ | `string` | null ได้ |   | `trp_…` |
| `inspectionType` | ใช่ | `string` | ค่า: `PRE_TRIP`, `POST_TRIP` |   |   |
| `inspectedAt` | ใช่ | `string (date-time)` |   | เวลาตรวจ (occurredAt — เวลาเครื่อง) |   |
| `receivedAt` | ใช่ | `string (date-time)` |   | เวลาที่ระบบรับ (receivedAt) |   |
| `odometerKm` | ใช่ | `number` |   |   | `182450` |
| `odometerFlag` | ใช่ | `string` | ค่า: `BACKWARDS`, `AFTER_LATER` · null ได้ | ธงเลขไมล์: BACKWARDS = น้อยกว่าค่าก่อนหน้า · AFTER_LATER = มากกว่าค่าที่อ่านหลังจากนั้น — ใบถูกเก็บแต่ไม่ลงประวัติเลขไมล์/ไม่อัปเดตรถ |   |
| `attachmentsPending` | ใช่ | `number` |   | รูปที่อ้างแต่ยังไม่มา (แอปอัปโหลดตามหลัง) — 0 = ครบ |   |
| `warnings` | ใช่ | `array<DvirWarningDto>` |   | คำเตือน (บันทึกได้ ไม่บล็อก) |   |
| `lat` | ใช่ | `number` | null ได้ |   |   |
| `lng` | ใช่ | `number` | null ได้ |   |   |
| `result` | ใช่ | `string` | ค่า: `PASS`, `PASS_WITH_DEFECTS`, `FAIL` |   |   |
| `defectCount` | ใช่ | `number` |   |   |   |
| `criticalDefectCount` | ใช่ | `number` |   |   |   |
| `defectsOpen` | ใช่ | `boolean` |   | ข้อบกพร่องค้าง = มีข้อไม่ผ่าน และยังไม่มีใบสั่งซ่อม หรือใบยังไม่ซ่อมเสร็จ |   |
| `photoCount` | ใช่ | `number` |   |   |   |
| `items` | ใช่ | `array<DvirItemDto>` |   |   |   |
| `workOrder` | ใช่ | `DvirWorkOrderRefDto` | null ได้ |   |   |
| `overrideReason` | ใช่ | `string` | null ได้ | เหตุผลอนุญาตออกรถทั้งที่ FAIL |   |
| `overriddenBy` | ใช่ | `DvirRefDto` | null ได้ |   |   |
| `overriddenAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `signatureDocumentId` | ใช่ | `string` | null ได้ |   | `doc_…` |
| `templateVersion` | ใช่ | `string` |   |   |   |
| `recordedVia` | ใช่ | `string` | ค่า: `APP`, `WEB` | APP = แอปคนขับ · WEB = บันทึกแทนคนขับ |   |
| `recordedBy` | ใช่ | `DvirRefDto` | null ได้ | ผู้บันทึกแทน (WEB) |   |
| `actions` | ใช่ | `array<string>` |   | สิทธิ์ของผู้เรียกตรวจแยก |   |
| `version` | ใช่ | `number` |   |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   |   |   |
| `updatedAt` | ใช่ | `string (date-time)` |   |   |   |

### DvirTemplateDto {#schema-DvirTemplateDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `vehicleId` | ใช่ | `string` |   |   | `veh_…` |
| `templateVersion` | ใช่ | `string` |   |   | `v-1a2b3c4d` |
| `source` | ใช่ | `string` | ค่า: `VEHICLE_TYPE`, `TENANT`, `SYSTEM` | ที่มาของ checklist: ค่าตั้งต่อประเภทรถ / ค่าตั้งของบริษัท / ชุดของระบบ |   |
| `items` | ใช่ | `array<DvirTemplateItemDto>` |   |   |   |
| `required` | ใช่ | `boolean` |   | บริษัทเปิดบังคับตรวจ (`dvir.required`) |   |
| `requiredToday` | ใช่ | `boolean` |   | ต้องตรวจวันนี้ = บังคับ และยังไม่มีใบ PRE_TRIP ของรถ (+ คนขับ ถ้าส่ง) วันนี้ (เวลาไทย) `requiredToday` |   |
