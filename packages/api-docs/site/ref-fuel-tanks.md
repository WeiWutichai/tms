# fuel-tanks

13 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/fuel-tanks`](#get-fuel-tanks) | `fuel-logs:read` |
| [`POST /v1/fuel-tanks`](#post-fuel-tanks) | `fuel-logs:approve` |
| [`GET /v1/fuel-tanks/losses`](#get-fuel-tanks-losses) | `fuel-logs:read` |
| [`GET /v1/fuel-tanks/{id}`](#get-fuel-tanks-id) | `fuel-logs:read` |
| [`PATCH /v1/fuel-tanks/{id}`](#patch-fuel-tanks-id) | `fuel-logs:approve` |
| [`GET /v1/fuel-tanks/{id}/movements`](#get-fuel-tanks-id-movements) | `fuel-logs:read` |
| [`POST /v1/fuel-tanks/{id}/receipts`](#post-fuel-tanks-id-receipts) | `fuel-logs:write` |
| [`POST /v1/fuel-tanks/{id}/dispenses`](#post-fuel-tanks-id-dispenses) | `fuel-logs:write` |
| [`POST /v1/fuel-tanks/{id}/dips`](#post-fuel-tanks-id-dips) | `fuel-logs:write` |
| [`GET /v1/fuel-tank-movements/{id}`](#get-fuel-tank-movements-id) | `fuel-logs:read` |
| [`GET /v1/fuel-tank-movements/{id}/history`](#get-fuel-tank-movements-id-history) | `fuel-logs:read` |
| [`POST /v1/fuel-tank-movements/{id}/reconcile`](#post-fuel-tank-movements-id-reconcile) | `fuel-logs:approve` |
| [`POST /v1/fuel-tank-movements/{id}/void`](#post-fuel-tank-movements-id-void) | `fuel-logs:approve` |

## ถังน้ำมันบริษัท + คงเหลือตามระบบ / ต้นทุนเฉลี่ย / วัดล่าสุด / ตัวเลขเดือนนี้ / จำนวนต่อแท็บ {#get-fuel-tanks}

`GET /v1/fuel-tanks`

scope: `fuel-logs:read` · operationId: `FuelTanks_list`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelTankListDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-tanks" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-tanks');
```

## ตั้งค่าถังน้ำมัน (ชื่อ ความจุ ชนิดน้ำมัน ค่าเผื่อส่วนต่าง) + ยอดยกมา (ไม่บังคับ) {#post-fuel-tanks}

`POST /v1/fuel-tanks`

scope: `fuel-logs:approve` · operationId: `FuelTanks_create`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateFuelTankDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `name` | ใช่ | `string` | ยาว ≤ 100 |   | `ถังน้ำมันบริษัท` |
| `capacityL` | ใช่ | `string` |   | ความจุ (ลิตร) | `20000.00` |
| `fuelType` |   | `string` | ค่า: `DIESEL`, `GASOLINE`, `NGV`, `LPG`, `EV`, `HYBRID` | ชนิดน้ำมันในถัง — ไม่ตรงกับรถที่จ่ายให้ = บันทึกน้ำมันเตือนผิดปกติ |   |
| `toleranceL` |   | `string` |   | ค่าเผื่อส่วนต่าง (ลิตร) — ค่าเริ่ม 20.00 | `20.00` |
| `tolerancePct` |   | `string` |   | ค่าเผื่อส่วนต่าง (% ของลิตรที่จ่ายออกตั้งแต่วัดครั้งก่อน) — ใช้ค่าที่มากกว่า · ค่าเริ่ม 0.50 | `0.50` |
| `openingLiters` |   | `string` |   | ยอดยกมา (ลิตร) | `4600.00` |
| `openingPricePerLiter` |   | `string` |   | ต้นทุน/ลิตร ของยอดยกมา (บังคับเมื่อมียอดยกมา) | `31.4200` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `FuelTankDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-tanks" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"name":"ถังน้ำมันบริษัท","capacityL":"20000.00","toleranceL":"20.00","tolerancePct":"0.50","openingLiters":"4600.00","openingPricePerLiter":"31.4200"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-tanks', {
  body: {
    "name": "ถังน้ำมันบริษัท",
    "capacityL": "20000.00",
    "toleranceL": "20.00",
    "tolerancePct": "0.50",
    "openingLiters": "4600.00",
    "openingPricePerLiter": "31.4200"
  },
});
```

## ค่าใช้จ่ายน้ำมันสูญหาย (หรือ gain) รายเดือนต่อถัง — ส่วนต่างของการวัดที่ปรับยอดแล้ว × ต้นทุนเฉลี่ย ณ เวลาวัด (FLT-183) {#get-fuel-tanks-losses}

`GET /v1/fuel-tanks/losses`

scope: `fuel-logs:read` · operationId: `FuelTanks_losses`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `from` | query |   | `string` | เดือนแรก (YYYY-MM เวลาไทย) — ค่าเริ่ม = เดือนนี้ |
| `to` | query |   | `string` | เดือนสุดท้าย (รวม) — ค่าเริ่ม = เดือนนี้ (หรือ from ถ้าเลยเดือนนี้) · ช่วงไม่เกิน 24 เดือน |
| `tankId` | query |   | `string` | เฉพาะถังนี้ |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelTankLossListDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-tanks/losses" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-tanks/losses');
```

## GET /v1/fuel-tanks/{id} {#get-fuel-tanks-id}

`GET /v1/fuel-tanks/{id}`

scope: `fuel-logs:read` · operationId: `FuelTanks_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelTankDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-tanks/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-tanks/{id}', {
  params: { path: { id: "…" } },
});
```

## แก้ชื่อ / ความจุ / ชนิดน้ำมัน / ค่าเผื่อส่วนต่าง (มีผลกับการวัดครั้งถัดไป) {#patch-fuel-tanks-id}

`PATCH /v1/fuel-tanks/{id}`

scope: `fuel-logs:approve` · operationId: `FuelTanks_update`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `UpdateFuelTankDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `name` |   | `string` | ยาว ≤ 100 |   |   |
| `capacityL` |   | `string` |   |   | `20000.00` |
| `fuelType` |   | `string` | ค่า: `DIESEL`, `GASOLINE`, `NGV`, `LPG`, `EV`, `HYBRID` · null ได้ |   |   |
| `toleranceL` |   | `string` |   |   | `20.00` |
| `tolerancePct` |   | `string` |   |   | `0.50` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelTankDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X PATCH "$TMS_BASE_URL/v1/fuel-tanks/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"capacityL":"20000.00","toleranceL":"20.00","tolerancePct":"0.50"}'
```

```ts
const { data, error } = await tms.PATCH('/v1/fuel-tanks/{id}', {
  params: { path: { id: "…" } },
  body: {
    "capacityL": "20000.00",
    "toleranceL": "20.00",
    "tolerancePct": "0.50"
  },
});
```

## รายการเข้า-ออกถัง (ใหม่สุดก่อน) — กรองชนิด / ส่วนต่างผิดปกติ / ค้นผู้ขาย-ทะเบียน {#get-fuel-tanks-id-movements}

`GET /v1/fuel-tanks/{id}/movements`

scope: `fuel-logs:read` · operationId: `FuelTanks_movements`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |
| `sort` | query |   | `string` ค่า: `-occurredAt` | เวลาเกิดใหม่สุดก่อน (ค่าเดียว) |
| `type` | query |   | `string` | ชนิด คั่นด้วย, (OPENING, RECEIVE, DISPENSE, DIP) — แท็บของหน้า |
| `flagged` | query |   | `string` | true = เฉพาะการวัดที่ส่วนต่างผิดปกติ (ไม่นับที่ยกเลิก) |
| `q` | query |   | `string` | ค้นผู้ขาย / ทะเบียนรถ (บางส่วน) |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelTankMovementPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-tanks/<id>/movements" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-tanks/{id}/movements', {
  params: { path: { id: "…" } },
});
```

## รับน้ำมันเข้าถัง — ลิตร ≤ ความจุ × 102 % − คงเหลือ · ราคาซื้อเข้าต้นทุนเฉลี่ย (moving average) {#post-fuel-tanks-id-receipts}

`POST /v1/fuel-tanks/{id}/receipts`

scope: `fuel-logs:write` · operationId: `FuelTanks_receive`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateTankReceiptDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `liters` | ใช่ | `string` |   |   | `6000.00` |
| `pricePerLiter` | ใช่ | `string` |   | ราคาซื้อ บาท/ลิตร (≤ 4 ตำแหน่ง) | `31.94` |
| `vendorId` |   | `string` |   | ผู้ขาย (ทะเบียนผู้ขาย — ใช้งานอยู่ + ประเภท FUEL_STATION) · ต้องส่ง vendorId หรือ vendorName อย่างใดอย่างหนึ่ง | `ven_…` |
| `vendorName` |   | `string` | ยาว ≤ 200 | ชื่อผู้ขายพิมพ์เอง (เลิกใช้ — ใช้ vendorId) · ส่ง vendorId แล้วไม่ต้องส่ง | `PTT สาขาบางนา กม.5` |
| `docNo` | ใช่ | `string` | ยาว ≤ 100 | เลขใบกำกับ | `IV6912-00412` |
| `receivedAt` |   | `string (date-time)` |   | เวลารับเข้า (ค่าเริ่ม = ตอนนี้) |   |
| `note` |   | `string` | ยาว ≤ 500 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `FuelTankMovementDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-tanks/<id>/receipts" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"liters":"6000.00","pricePerLiter":"31.94","vendorId":"ven_…","vendorName":"PTT สาขาบางนา กม.5","docNo":"IV6912-00412"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-tanks/{id}/receipts', {
  params: { path: { id: "…" } },
  body: {
    "liters": "6000.00",
    "pricePerLiter": "31.94",
    "vendorId": "ven_…",
    "vendorName": "PTT สาขาบางนา กม.5",
    "docNo": "IV6912-00412"
  },
});
```

## จ่ายน้ำมันให้รถบริษัท → บันทึกน้ำมันของรถ (source COMPANY_TANK, ต้นทุนเฉลี่ย) "รอตรวจ" {#post-fuel-tanks-id-dispenses}

`POST /v1/fuel-tanks/{id}/dispenses`

scope: `fuel-logs:write` · operationId: `FuelTanks_dispense`

ลิตร > คงเหลือ = 422 `tank_insufficient` · รถร่วม = 422 `vehicle_not_own` · มิเตอร์หัวจ่าย (ไม่บังคับ) หลัง − ก่อน ≠ ลิตร ± 0.5 = 422 · ไม่ต่อเนื่องกับรายการก่อน = `meterGap` (เตือน) · บันทึกก่อนการวัดล่าสุด = 422 `tank_before_last_dip`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateTankDispenseDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `vehicleId` | ใช่ | `string` |   | รถบริษัทเท่านั้น | `veh_…` |
| `liters` | ใช่ | `string` |   |   | `180.00` |
| `odometerKm` | ใช่ | `number` |   | เลขไมล์รถ (กม.) | `125400` |
| `driverId` |   | `string` |   | คนขับที่รับน้ำมัน | `drv_…` |
| `dispensedAt` |   | `string (date-time)` |   | เวลาจ่าย (ค่าเริ่ม = ตอนนี้) |   |
| `meterBefore` |   | `string` |   | มิเตอร์หัวจ่ายก่อนจ่าย (ไม่บังคับ — ใส่คู่กับ meterAfter; หลัง − ก่อน = ลิตร ± 0.5) | `12340.00` |
| `meterAfter` |   | `string` |   |   | `12520.00` |
| `isFullTank` |   | `boolean` |   | เติมเต็มถังรถ · ไม่ส่ง = true · ฟอร์มเว็บส่ง false (ต้นแบบไม่มีช่อง) |   |
| `note` |   | `string` | ยาว ≤ 500 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `FuelTankMovementDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-tanks/<id>/dispenses" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"vehicleId":"veh_…","liters":"180.00","odometerKm":125400,"driverId":"drv_…","meterBefore":"12340.00","meterAfter":"12520.00"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-tanks/{id}/dispenses', {
  params: { path: { id: "…" } },
  body: {
    "vehicleId": "veh_…",
    "liters": "180.00",
    "odometerKm": 125400,
    "driverId": "drv_…",
    "meterBefore": "12340.00",
    "meterAfter": "12520.00"
  },
});
```

## บันทึกวัดยอดถัง — ส่วนต่าง = วัดได้ − ยอดตามระบบ · เกิน max(ค่าเผื่อลิตร, ค่าเผื่อ % × ลิตรที่จ่ายตั้งแต่วัดครั้งก่อน) = ผิดปกติ {#post-fuel-tanks-id-dips}

`POST /v1/fuel-tanks/{id}/dips`

scope: `fuel-logs:write` · operationId: `FuelTanks_dip`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateTankDipDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `measuredLiters` | ใช่ | `string` |   | ปริมาณที่วัดได้ (ลิตร) | `12120.00` |
| `measuredAt` |   | `string (date-time)` |   | เวลาวัด (ค่าเริ่ม = ตอนนี้) |   |
| `note` |   | `string` | ยาว ≤ 500 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `FuelTankMovementDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-tanks/<id>/dips" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"measuredLiters":"12120.00"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-tanks/{id}/dips', {
  params: { path: { id: "…" } },
  body: {
    "measuredLiters": "12120.00"
  },
});
```

## GET /v1/fuel-tank-movements/{id} {#get-fuel-tank-movements-id}

`GET /v1/fuel-tank-movements/{id}`

scope: `fuel-logs:read` · operationId: `FuelTanks_getMovement`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelTankMovementDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-tank-movements/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-tank-movements/{id}', {
  params: { path: { id: "…" } },
});
```

## GET /v1/fuel-tank-movements/{id}/history {#get-fuel-tank-movements-id-history}

`GET /v1/fuel-tank-movements/{id}/history`

scope: `fuel-logs:read` · operationId: `FuelTanks_history`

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
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/fuel-tank-movements/<id>/history" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/fuel-tank-movements/{id}/history', {
  params: { path: { id: "…" } },
});
```

## ปรับยอดตามวัด (การวัดล่าสุด) — ยอดตามระบบ = ที่วัดได้ · เหตุผล ≥ 10 ตัวอักษร + audit {#post-fuel-tank-movements-id-reconcile}

`POST /v1/fuel-tank-movements/{id}/reconcile`

scope: `fuel-logs:approve` · operationId: `FuelTanks_reconcile`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `TankReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `วัดซ้ำแล้วยอดตรง ปรับตามจริง` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelTankMovementDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-tank-movements/<id>/reconcile" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"วัดซ้ำแล้วยอดตรง ปรับตามจริง"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-tank-movements/{id}/reconcile', {
  params: { path: { id: "…" } },
  body: {
    "reason": "วัดซ้ำแล้วยอดตรง ปรับตามจริง"
  },
});
```

## ยกเลิกรายการ (ไม่มีการลบ) — เหตุผล ≥ 10 ตัวอักษร + audit {#post-fuel-tank-movements-id-void}

`POST /v1/fuel-tank-movements/{id}/void`

scope: `fuel-logs:approve` · operationId: `FuelTanks_void`

มีการวัดยอดหลังรายการนี้ = 409 (ยกเลิกการวัดก่อน) · จ่ายออกที่บันทึกน้ำมันตรวจแล้ว (ลงต้นทุนรถแล้ว) = 409 · จ่ายออกที่บันทึกน้ำมันยังรอตรวจ → บันทึกนั้นถูกแจ้งผิดปกติด้วยเหตุผลเดียวกัน · ยกเลิกรับเข้าแล้วคงเหลือติดลบ = 409

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag (version) — ไม่ตรง → 412 |

**Request body** `TankReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `วัดซ้ำแล้วยอดตรง ปรับตามจริง` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `FuelTankMovementDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ หรือแพ็กเกจไม่มีฟีเจอร์ `fleetx` (ยาง อะไหล่ ถังน้ำมัน) — [feature_not_in_plan](errors.md#feature_not_in_plan) | `ProblemDto` |
| `404` | ไม่พบถัง/รายการ (รวมของบริษัทอื่น) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | สถานะไม่ให้ทำรายการนี้ / ชนกับการแก้ไขพร้อมกัน — [invalid_state_transition](errors.md#invalid_state_transition), [concurrent_update](errors.md#concurrent_update), [idempotency_in_progress](errors.md#idempotency_in_progress) | `ProblemDto` |
| `412` | If-Match ไม่ตรง version — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed), [idempotency_mismatch](errors.md#idempotency_mismatch) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/fuel-tank-movements/<id>/void" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"วัดซ้ำแล้วยอดตรง ปรับตามจริง"}'
```

```ts
const { data, error } = await tms.POST('/v1/fuel-tank-movements/{id}/void', {
  params: { path: { id: "…" } },
  body: {
    "reason": "วัดซ้ำแล้วยอดตรง ปรับตามจริง"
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

### FuelTankDto {#schema-FuelTankDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `ftnk_…` |
| `name` | ใช่ | `string` |   |   |   |
| `fuelType` | ใช่ | `string` | ค่า: `DIESEL`, `GASOLINE`, `NGV`, `LPG`, `EV`, `HYBRID` · null ได้ |   |   |
| `capacityL` | ใช่ | `string` |   |   | `20000.00` |
| `toleranceL` | ใช่ | `string` |   |   | `20.00` |
| `tolerancePct` | ใช่ | `string` |   |   | `0.50` |
| `bookLiters` | ใช่ | `string` |   | คงเหลือตามระบบ = รับ/ยกมา − จ่าย + ส่วนต่างที่ปรับยอดแล้ว (FLT-181) | `12080.00` |
| `avgCostPerLiter` | ใช่ | `string` | null ได้ | ต้นทุนเฉลี่ย/ลิตร แบบ moving average (FLT-180) — null = ยังไม่มีการรับเข้า | `31.6429` |
| `lastDip` | ใช่ | `FuelTankLastDipDto` | null ได้ |   |   |
| `month` | ใช่ | `string` |   | เดือนของตัวเลข "เดือนนี้" (เวลาไทย) | `2026-12` |
| `receivedThisMonthL` | ใช่ | `string` |   | รับเข้าเดือนนี้ (ลิตร — ไม่นับยอดยกมา) | `6000.00` |
| `dispensedThisMonthL` | ใช่ | `string` |   | จ่ายออกเดือนนี้ (ลิตร) | `1610.00` |
| `lossThisMonthL` | ใช่ | `string` |   | น้ำมันสูญหายเดือนนี้ (ลิตร) = −Σ ส่วนต่างของการวัดที่ปรับยอดแล้วในเดือน (ไม่นับที่ยกเลิก) · ลบ = เกิน (FLT-183) | `170.00` |
| `lossThisMonthAmount` | ใช่ | `string` |   | ค่าใช้จ่ายน้ำมันสูญหายเดือนนี้ (บาท) = Σ lossAmount ของการวัดที่ปรับยอดแล้วในเดือน · ลบ = gain (FLT-183) | `5408.39` |
| `flaggedOpen` | ใช่ | `number` |   | การวัดที่ส่วนต่างผิดปกติและยังไม่ปรับยอด (badge เมนู) |   |
| `counts` | ใช่ | `FuelTankTabCountsDto` |   |   |   |
| `version` | ใช่ | `number` |   |   |   |

### FuelTankListDto {#schema-FuelTankListDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<FuelTankDto>` |   |   |   |

### FuelTankLossListDto {#schema-FuelTankLossListDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `from` | ใช่ | `string` |   |   | `2026-12` |
| `to` | ใช่ | `string` |   |   | `2026-12` |
| `data` | ใช่ | `array<FuelTankLossRowDto>` |   | ต่อเดือนต่อถัง (มีรายการเท่านั้น) |   |
| `totalLossLiters` | ใช่ | `string` |   |   | `170.00` |
| `totalLossAmount` | ใช่ | `string` |   |   | `5408.39` |

### FuelTankMovementDto {#schema-FuelTankMovementDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `ftmv_…` |
| `movementNo` | ใช่ | `string` |   |   | `TK-0001` |
| `tankId` | ใช่ | `string` |   |   | `ftnk_…` |
| `type` | ใช่ | `string` | ค่า: `OPENING`, `RECEIVE`, `DISPENSE`, `DIP` | OPENING ยอดยกมา · RECEIVE รับเข้าถัง · DISPENSE จ่ายออก · DIP วัดยอด |   |
| `occurredAt` | ใช่ | `string (date-time)` |   |   |   |
| `liters` | ใช่ | `string` | null ได้ |   | `180.00` |
| `pricePerLiter` | ใช่ | `string` | null ได้ | รับเข้า/ยกมา = ราคาซื้อ · จ่ายออก = ต้นทุนเฉลี่ย ณ เวลาจ่าย | `31.9400` |
| `amount` | ใช่ | `string` | null ได้ |   | `5749.20` |
| `vendorId` | ใช่ | `string` | null ได้ |   | `ven_…` |
| `vendorName` | ใช่ | `string` | null ได้ | ชื่อผู้ขาย ณ ตอนบันทึก |   |
| `docNo` | ใช่ | `string` | null ได้ |   |   |
| `vehicle` | ใช่ | `TankMovementVehicleDto` | null ได้ |   |   |
| `driverId` | ใช่ | `string` | null ได้ |   | `drv_…` |
| `driverName` | ใช่ | `string` | null ได้ |   |   |
| `odometerKm` | ใช่ | `number` | null ได้ |   |   |
| `meterBefore` | ใช่ | `string` | null ได้ |   |   |
| `meterAfter` | ใช่ | `string` | null ได้ |   |   |
| `meterGap` | ใช่ | `boolean` |   | มิเตอร์หัวจ่ายไม่ต่อเนื่องกับรายการก่อน (FLT-185 — เตือน) |   |
| `fuelLog` | ใช่ | `TankMovementFuelLogDto` | null ได้ | บันทึกน้ำมันของรถที่สร้างจากการจ่ายครั้งนี้ |   |
| `bookLiters` | ใช่ | `string` | null ได้ | วัดยอด: ยอดตามระบบ ณ เวลาวัด |   |
| `measuredLiters` | ใช่ | `string` | null ได้ |   |   |
| `varianceLiters` | ใช่ | `string` | null ได้ | วัดได้ − ยอดตามระบบ |   |
| `thresholdLiters` | ใช่ | `string` | null ได้ | เกณฑ์ = max(ค่าเผื่อลิตร, ค่าเผื่อ % × ลิตรที่จ่ายตั้งแต่วัดครั้งก่อน) |   |
| `flagged` | ใช่ | `boolean` |   | ส่วนต่างเกินเกณฑ์ |   |
| `reconciled` | ใช่ | `boolean` |   | ปรับยอดตามวัดแล้ว (ส่วนต่างเข้ายอดตามระบบ) |   |
| `reconciledAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `reconciledByName` | ใช่ | `string` | null ได้ |   |   |
| `reconcileReason` | ใช่ | `string` | null ได้ |   |   |
| `lossCostPerLiter` | ใช่ | `string` | null ได้ | ปรับยอดแล้ว: ต้นทุนเฉลี่ย/ลิตร ณ เวลาวัด ที่ใช้คิดมูลค่าส่วนต่าง (FLT-183) | `31.8141` |
| `lossAmount` | ใช่ | `string` | null ได้ | ปรับยอดแล้ว: ค่าใช้จ่ายน้ำมันสูญหายของเดือนที่วัด = −ส่วนต่าง × ต้นทุนเฉลี่ย (บวก = สูญหาย · ลบ = gain) — ยกเลิกการวัด = ไม่นับ | `6680.96` |
| `note` | ใช่ | `string` | null ได้ |   |   |
| `voided` | ใช่ | `boolean` |   |   |   |
| `voidedAt` | ใช่ | `string (date-time)` | null ได้ |   |   |
| `voidedByName` | ใช่ | `string` | null ได้ |   |   |
| `voidReason` | ใช่ | `string` | null ได้ |   |   |
| `createdByName` | ใช่ | `string` | null ได้ |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   | เวลาที่ระบบรับ (receivedAt) |   |
| `actions` | ใช่ | `array<string>` |   | สิ่งที่ทำได้ตอนนี้ (ไม่รวมสิทธิ์ผู้เรียก) |   |
| `version` | ใช่ | `number` |   |   |   |

### FuelTankMovementPageDto {#schema-FuelTankMovementPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<FuelTankMovementDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |
