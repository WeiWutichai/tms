# fuel-logs

6 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/fuel-logs`](#get-fuel-logs) | `fuel-logs:read` |
| [`POST /v1/fuel-logs`](#post-fuel-logs) | `fuel-logs:write` |
| [`GET /v1/fuel-logs/summary`](#get-fuel-logs-summary) | `fuel-logs:read` |
| [`GET /v1/fuel-logs/{id}`](#get-fuel-logs-id) | `fuel-logs:read` |
| [`POST /v1/fuel-logs/{id}/approve`](#post-fuel-logs-id-approve) | `fuel-logs:approve` |
| [`POST /v1/fuel-logs/{id}/reject`](#post-fuel-logs-id-reject) | `fuel-logs:approve` |

## รายการบันทึกน้ำมัน/ค่าใช้จ่ายเดินรถ (วันที่เติมใหม่สุดก่อน) — กรองประเภท/สถานะ/ที่มา/ผิดปกติ/ทะเบียน/คนขับ/ปั๊ม {#get-fuel-logs}

`GET /v1/fuel-logs`

scope: `fuel-logs:read` · operationId: `FuelLogs_list`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |
| `sort` | query |   | `string` ค่า: `-filledAt` | วันที่เติมใหม่สุดก่อน (ค่าเดียว) |
| `entryType` | query |   | `string` | ประเภท คั่นด้วย, (FUEL, TOLL, FINE, PARKING, OTHER) — แท็บของหน้า |
| `status` | query |   | `string` | สถานะ คั่นด้วย, (PENDING, APPROVED, REJECTED) |
| `source` | query |   | `string` | ที่มา คั่นด้วย, (MANUAL, DRIVER_APP, CASH_ADVANCE, …) |
| `anomaly` | query |   | `string` | true = เฉพาะรายการผิดปกติ (ระบบตรวจพบ หรือถูกแจ้งผิดปกติ/ตีกลับ) |
| `advance` | query |   | `string` | true = เฉพาะรายการที่เกี่ยวกับเงินเบิก (ผูกเงินเบิก หรือมาจากการเคลียร์ — ป้ายที่มา "เบิกเงิน") · false = ไม่เกี่ยว |
| `plate` | query |   | `string` | ค้นทะเบียน (บางส่วน) |
| `driver` | query |   | `string` | ค้นชื่อคนขับ (บางส่วน) |
| `station` | query |   | `string` | ค้นปั๊ม / ผู้ขาย (บางส่วน) |
| `filledFrom` | query |   | `string (date-time)` | เวลาที่เติมตั้งแต่ (รวม) — เช่น `from` ของ /fuel-logs/summary |
| `filledTo` | query |   | `string (date-time)` | เวลาที่เติมก่อน (ไม่รวม) |
| `vehicleId` | query |   | `string` |   |
| `driverId` | query |   | `string` |   |
| `cashAdvanceId` | query |   | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelLogPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`fuel-logs:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-logs" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-logs');
```

## บันทึกเติมน้ำมัน / ค่าใช้จ่ายเดินรถด้วยมือ → "รอตรวจ" (เลข FX) {#post-fuel-logs}

`POST /v1/fuel-logs`

scope: `fuel-logs:write` · operationId: `FuelLogs_create`

กม./ลิตร คิดเมื่อเต็มถังและมีเลขไมล์ (เทียบเต็มถังครั้งก่อน) · ผิดปกติ (ลิตรเกินถัง/เลขไมล์ถอยหลัง/ชนิดน้ำมันไม่ตรง/กม.ต่อลิตรเบี่ยง > 20%) = เตือน ไม่บล็อก · ระบุ `cashAdvanceId` = ผูกเป็นค่าใช้จ่ายของเงินเบิก (ยอดคงเหลือลดเมื่อตรวจแล้ว) · ยอดตามที่กรอก (ไม่แยก VAT)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateFuelLogDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `vehicleId` | ใช่ | `string` |   |   | `veh_…` |
| `driverId` |   | `string` |   | คนขับที่เติม/จ่าย | `drv_…` |
| `tripId` |   | `string` |   | เที่ยวที่เกี่ยว (รถต้องตรงกับเที่ยว) | `trp_…` |
| `entryType` | ใช่ | `string` | ค่า: `FUEL`, `TOLL`, `FINE`, `PARKING`, `OTHER` | รายการที่ไม่ใช่น้ำมันใช้แค่ amount |   |
| `filledAt` | ใช่ | `string (date-time)` |   | เวลาที่เติม/จ่ายจริง — อนาคตไม่ได้ |   |
| `liters` |   | `string` |   | ลิตร (เฉพาะน้ำมัน) | `62.00` |
| `pricePerLiter` |   | `string` |   | บาท/ลิตร (เฉพาะน้ำมัน) | `31.94` |
| `amount` | ใช่ | `string` |   | ยอดรวมตามใบเสร็จ (บังคับ — เก็บตามที่กรอก ไม่แยก VAT) | `1980.28` |
| `fuelType` |   | `string` |   | ชนิดน้ำมัน (เฉพาะน้ำมัน) — ไม่ตรงกับรถ = เตือนผิดปกติ | `DIESEL` |
| `odometerKm` |   | `number` |   | เลขไมล์ (กม.) | `125400` |
| `isFullTank` |   | `boolean` |   | เติมเต็มถัง — ใช้คิด กม./ลิตร (เฉพาะน้ำมัน) |   |
| `station` |   | `string` | ยาว ≤ 200 |   | `PTT สาขาบางนา กม.5` |
| `receiptDocumentId` |   | `string` |   | รูปใบเสร็จ (POST /v1/documents kind RECEIPT) | `doc_…` |
| `cashAdvanceId` |   | `string` |   | เงินเบิกที่ใช้จ่าย (ต้องเป็นของคนขับคนเดียวกัน · ยังไม่เคลียร์) — ผูกเป็นค่าใช้จ่ายของเงินเบิก | `cadv_…` |
| `note` |   | `string` | ยาว ≤ 500 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `FuelLogDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`fuel-logs:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-logs" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"vehicleId":"veh_…","driverId":"drv_…","tripId":"trp_…","entryType":"FUEL","filledAt":"2026-11-20T08:00:00+07:00","liters":"62.00","pricePerLiter":"31.94","amount":"1980.28","fuelType":"DIESEL","odometerKm":125400,"station":"PTT สาขาบางนา กม.5","receiptDocumentId":"doc_…","cashAdvanceId":"cadv_…"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-logs', {
  body: {
    "vehicleId": "veh_…",
    "driverId": "drv_…",
    "tripId": "trp_…",
    "entryType": "FUEL",
    "filledAt": "2026-11-20T08:00:00+07:00",
    "liters": "62.00",
    "pricePerLiter": "31.94",
    "amount": "1980.28",
    "fuelType": "DIESEL",
    "odometerKm": 125400,
    "station": "PTT สาขาบางนา กม.5",
    "receiptDocumentId": "doc_…",
    "cashAdvanceId": "cadv_…"
  },
});
```

## KPI เดือนนี้ (ลิตร / บาท / กม.ต่อลิตรเฉลี่ย) + รายการผิดปกติ + จำนวนต่อแท็บ {#get-fuel-logs-summary}

`GET /v1/fuel-logs/summary`

scope: `fuel-logs:read` · operationId: `FuelLogs_summary`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelLogSummaryDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`fuel-logs:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-logs/summary" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-logs/summary');
```

## GET /v1/fuel-logs/{id} {#get-fuel-logs-id}

`GET /v1/fuel-logs/{id}`

scope: `fuel-logs:read` · operationId: `FuelLogs_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelLogDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`fuel-logs:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-logs/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-logs/{id}', {
  params: { path: { id: "…" } },
});
```

## ตรวจแล้ว (รอตรวจ → อนุมัติ) — ลงต้นทุนรถ 1 แถว + เลขไมล์ · เหตุผล ≥ 10 ตัวอักษร {#post-fuel-logs-id-approve}

`POST /v1/fuel-logs/{id}/approve`

scope: `fuel-logs:approve` · operationId: `FuelLogs_approve`

รถบริษัท → `vehicle_cost` หมวดตามประเภท (อนุมัติซ้ำ = 409 ไม่สร้างเพิ่ม) · เลขไมล์ลงประวัติ source FUEL_LOG (ผิดลำดับเวลา = ไม่ลง) · ผูกเงินเบิก = ค่าใช้จ่ายของเงินเบิกอนุมัติด้วย · ผู้บันทึกตรวจเองไม่ได้ (403 `self_approval_forbidden`)

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `FuelLogReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `ตรวจใบเสร็จแล้ว ยอดตรงกับลิตร` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelLogDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`fuel-logs:approve`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-logs/<id>/approve" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"ตรวจใบเสร็จแล้ว ยอดตรงกับลิตร"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-logs/{id}/approve', {
  params: { path: { id: "…" } },
  body: {
    "reason": "ตรวจใบเสร็จแล้ว ยอดตรงกับลิตร"
  },
});
```

## แจ้งผิดปกติ / ตีกลับ (รอตรวจ → ตีกลับ) — ไม่ลงต้นทุนรถ · เหตุผล ≥ 10 ตัวอักษร (ข้อความถึงคนขับ) {#post-fuel-logs-id-reject}

`POST /v1/fuel-logs/{id}/reject`

scope: `fuel-logs:approve` · operationId: `FuelLogs_reject`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `FuelLogReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `ตรวจใบเสร็จแล้ว ยอดตรงกับลิตร` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelLogDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`fuel-logs:approve`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบเที่ยว (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-logs/<id>/reject" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"ตรวจใบเสร็จแล้ว ยอดตรงกับลิตร"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-logs/{id}/reject', {
  params: { path: { id: "…" } },
  body: {
    "reason": "ตรวจใบเสร็จแล้ว ยอดตรงกับลิตร"
  },
});
```

## Schema ของ response {#schemas}

### FuelLogDto {#schema-FuelLogDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `fuel_…` |
| `logNo` | ใช่ | `string` |   |   | `FX-2612-0001` |
| `entryType` | ใช่ | `string` | ค่า: `FUEL`, `TOLL`, `FINE`, `PARKING`, `OTHER` |   |   |
| `status` | ใช่ | `string` | ค่า: `PENDING`, `APPROVED`, `REJECTED` | PENDING รอตรวจ · APPROVED ตรวจแล้ว (ลงต้นทุนรถแล้ว) · REJECTED แจ้งผิดปกติ (ไม่ลงต้นทุน) |   |
| `source` | ใช่ | `string` | ค่า: `MANUAL`, `DRIVER_APP`, `DRIVER_LINK`, `FLEET_CARD_IMPORT`, `CASH_ADVANCE`, `GPS_SENSOR`, `COMPANY_TANK` |   |   |
| `vehicle` | ใช่ | `FuelLogVehicleDto` |   |   |   |
| `driverId` | ใช่ | `string` | null ได้ |   | `drv_…` |
| `driverName` | ใช่ | `string` | null ได้ |   |   |
| `tripId` | ใช่ | `string` | null ได้ |   | `trp_…` |
| `tripNo` | ใช่ | `string` | null ได้ |   |   |
| `filledAt` | ใช่ | `string (date-time)` |   |   |   |
| `liters` | ใช่ | `string` | null ได้ |   | `62.00` |
| `pricePerLiter` | ใช่ | `string` | null ได้ |   | `31.94` |
| `amount` | ใช่ | `string` |   |   | `1980.28` |
| `fuelType` | ใช่ | `string` | null ได้ |   |   |
| `odometerKm` | ใช่ | `number` | null ได้ |   | `125400` |
| `isFullTank` | ใช่ | `boolean` |   |   |   |
| `station` | ใช่ | `string` | null ได้ |   |   |
| `kmPerLiter` | ใช่ | `string` | null ได้ | กม./ลิตร รอบนี้ (เต็มถัง → เต็มถัง) | `7.21` |
| `vehicleAvgKmPerLiter` | ใช่ | `string` | null ได้ | ค่าเฉลี่ย กม./ลิตร ของรถคันนี้ ณ ตอนบันทึก (Σ ระยะ ÷ Σ ลิตร) — ค่าที่ใช้ตัดสิน KMPL_LOW/HIGH และ "ต่ำกว่าเฉลี่ย N%" | `7.40` |
| `anomalyFlag` | ใช่ | `boolean` |   |   |   |
| `anomalies` | ใช่ | `array<string>` |   |   |   |
| `receipt` | ใช่ | `FuelLogReceiptDto` | null ได้ |   |   |
| `cashAdvanceId` | ใช่ | `string` | null ได้ |   | `cadv_…` |
| `cashAdvanceNo` | ใช่ | `string` | null ได้ |   | `ADV-2611-0021` |
| `note` | ใช่ | `string` | null ได้ |   |   |
| `createdByName` | ใช่ | `string` | null ได้ |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   | เวลาที่ระบบรับ (receivedAt) |   |
| `decidedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `decidedByName` | ใช่ | `string` | null ได้ |   |   |
| `decisionReason` | ใช่ | `string` | null ได้ |   |   |
| `createdBySelf` | ใช่ | `boolean` |   | ผู้เรียกคือผู้บันทึก (รวม API key ของผู้นั้น) — ตรวจ/แจ้งผิดปกติไม่ได้ (maker-checker) |   |
| `version` | ใช่ | `number` |   |   |   |

### FuelLogPageDto {#schema-FuelLogPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<FuelLogDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### FuelLogSummaryDto {#schema-FuelLogSummaryDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `month` | ใช่ | `string` |   | เดือนของ KPI (เวลาไทย) | `2026-12` |
| `from` | ใช่ | `string (date-time)` |   | ต้นเดือน (เวลาไทย) — ใช้กรองรายการ filledFrom |   |
| `to` | ใช่ | `string (date-time)` |   | ต้นเดือนถัดไป — ใช้กรองรายการ filledTo |   |
| `litersThisMonth` | ใช่ | `string` |   | ลิตรเดือนนี้ (น้ำมัน ไม่นับที่แจ้งผิดปกติ) | `1240.50` |
| `amountThisMonth` | ใช่ | `string` |   | บาทเดือนนี้ (ทุกประเภท ไม่นับที่แจ้งผิดปกติ) | `48200.00` |
| `avgKmPerLiter` | ใช่ | `string` | null ได้ | กม./ลิตร เฉลี่ยเดือนนี้ ถ่วงน้ำหนัก (Σ ระยะ ÷ Σ ลิตร ของรอบเต็มถัง) | `7.18` |
| `anomalyCount` | ใช่ | `number` |   | รายการผิดปกติเดือนนี้ (ระบบตรวจพบ หรือแจ้งผิดปกติ) |   |
| `counts` | ใช่ | `FuelLogTabCountsDto` |   | จำนวนต่อแท็บ (ทุกสถานะ) |   |
