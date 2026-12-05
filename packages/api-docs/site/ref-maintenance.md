# maintenance

8 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/maintenance-plans`](#get-maintenance-plans) | `work-orders:read` |
| [`POST /v1/maintenance-plans`](#post-maintenance-plans) | `work-orders:write` |
| [`GET /v1/maintenance-plans/{id}`](#get-maintenance-plans-id) | `work-orders:read` |
| [`PATCH /v1/maintenance-plans/{id}`](#patch-maintenance-plans-id) | `work-orders:write` |
| [`GET /v1/maintenance-plans/{id}/history`](#get-maintenance-plans-id-history) | `work-orders:read` |
| [`POST /v1/maintenance-plans/{id}/deactivate`](#post-maintenance-plans-id-deactivate) | `work-orders:write` |
| [`POST /v1/maintenance-plans/{id}/activate`](#post-maintenance-plans-id-activate) | `work-orders:write` |
| [`GET /v1/maintenance-schedules/due`](#get-maintenance-schedules-due) | `work-orders:read` |

## GET /v1/maintenance-plans {#get-maintenance-plans}

`GET /v1/maintenance-plans`

scope: `work-orders:read` · operationId: `MaintenancePlans_list`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `vehicleTypeId` | query |   | `string` | ประเภทรถ (`vty_…`) — รวมแผนที่ใช้กับทุกประเภท |
| `status` | query |   | `string` | คั่นด้วย, (active,inactive) · ไม่ส่ง = เฉพาะ active |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | เรียงตามลำดับในตาราง | `MaintenancePlanListDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/maintenance-plans" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/maintenance-plans');
```

## เพิ่มงานในแผน PM {#post-maintenance-plans}

`POST /v1/maintenance-plans`

scope: `work-orders:write` · operationId: `MaintenancePlans_create`

อย่างน้อยหนึ่งในสอง: ทุก N กม. (500–500,000) / ทุก N วัน (7–1,825) — เงื่อนไขที่ถึงก่อน · ชื่องานห้ามซ้ำในประเภทรถเดียวกัน

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateMaintenancePlanDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `intervalKm` |   | `number` | ≥ 500 · ≤ 500000 · null ได้ | ทุก N กม. — อย่างน้อยหนึ่งในสอง (กม./วัน) · เงื่อนไขที่ถึงก่อน | `10000` |
| `intervalDays` |   | `number` | ≥ 7 · ≤ 1825 · null ได้ | ทุก N วัน | `180` |
| `leadKm` |   | `number` | ≥ 0 · ≤ 100000 | เตือนล่วงหน้า (กม.) · ค่าเริ่ม 1,000 | `1000` |
| `leadDays` |   | `number` | ≥ 0 · ≤ 365 | เตือนล่วงหน้า (วัน) · ค่าเริ่ม 7 | `14` |
| `estimatedCost` |   | `string` | null ได้ | ค่าใช้จ่ายประมาณ (บาท) | `2800.00` |
| `sortOrder` |   | `number` |   | ลำดับในตาราง | `0` |
| `name` | ใช่ | `string` | ยาว ≤ 120 |   | `เปลี่ยนน้ำมันเครื่อง` |
| `vehicleTypeId` |   | `string` | null ได้ | ประเภทรถ — null/ไม่ส่ง = ทุกประเภท | `vty_…` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `MaintenancePlanDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/maintenance-plans" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"leadKm":1000,"leadDays":14,"sortOrder":0,"name":"เปลี่ยนน้ำมันเครื่อง"}'
```

```ts
const { data, error } = await tms.POST('/v1/maintenance-plans', {
  body: {
    "leadKm": 1000,
    "leadDays": 14,
    "sortOrder": 0,
    "name": "เปลี่ยนน้ำมันเครื่อง"
  },
});
```

## GET /v1/maintenance-plans/{id} {#get-maintenance-plans-id}

`GET /v1/maintenance-plans/{id}`

scope: `work-orders:read` · operationId: `MaintenancePlans_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `MaintenancePlanDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/maintenance-plans/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/maintenance-plans/{id}', {
  params: { path: { id: "…" } },
});
```

## แก้รอบ/เตือนล่วงหน้า — กำหนดครบทุกคันคำนวณใหม่จากจุดเริ่มรอบเดิม {#patch-maintenance-plans-id}

`PATCH /v1/maintenance-plans/{id}`

scope: `work-orders:write` · operationId: `MaintenancePlans_update`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag จาก GET — ไม่ตรง → 412 |

**Request body** `UpdateMaintenancePlanDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `intervalKm` |   | `number` | ≥ 500 · ≤ 500000 · null ได้ | ทุก N กม. — อย่างน้อยหนึ่งในสอง (กม./วัน) · เงื่อนไขที่ถึงก่อน | `10000` |
| `intervalDays` |   | `number` | ≥ 7 · ≤ 1825 · null ได้ | ทุก N วัน | `180` |
| `leadKm` |   | `number` | ≥ 0 · ≤ 100000 | เตือนล่วงหน้า (กม.) · ค่าเริ่ม 1,000 | `1000` |
| `leadDays` |   | `number` | ≥ 0 · ≤ 365 | เตือนล่วงหน้า (วัน) · ค่าเริ่ม 7 | `14` |
| `estimatedCost` |   | `string` | null ได้ | ค่าใช้จ่ายประมาณ (บาท) | `2800.00` |
| `sortOrder` |   | `number` |   | ลำดับในตาราง | `0` |
| `name` |   | `string` | ยาว ≤ 120 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `MaintenancePlanDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `412` | If-Match ไม่ตรงกับ version ปัจจุบัน (ETag จาก GET) — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X PATCH "$TMS_BASE_URL/v1/maintenance-plans/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"leadKm":1000,"leadDays":14,"sortOrder":0}'
```

```ts
const { data, error } = await tms.PATCH('/v1/maintenance-plans/{id}', {
  params: { path: { id: "…" } },
  body: {
    "leadKm": 1000,
    "leadDays": 14,
    "sortOrder": 0
  },
});
```

## GET /v1/maintenance-plans/{id}/history {#get-maintenance-plans-id-history}

`GET /v1/maintenance-plans/{id}/history`

scope: `work-orders:read` · operationId: `MaintenancePlans_history`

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
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/maintenance-plans/<id>/history" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/maintenance-plans/{id}/history', {
  params: { path: { id: "…" } },
});
```

## ปิดใช้งานในแผน (เหตุผล ≥ 10) — ไม่แสดงในปฏิทินอีก · ประวัติคงเดิม {#post-maintenance-plans-id-deactivate}

`POST /v1/maintenance-plans/{id}/deactivate`

scope: `work-orders:write` · operationId: `MaintenancePlans_deactivate`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag จาก GET — ไม่ตรง → 412 |

**Request body** `MasterReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` | ใช่ | `string` | ยาว ≤ 500 · ยาว ≥ 10 |   | `เลิกใช้บริการตั้งแต่ ธ.ค. 2569` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `MaintenancePlanDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `412` | If-Match ไม่ตรงกับ version ปัจจุบัน (ETag จาก GET) — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/maintenance-plans/<id>/deactivate" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"เลิกใช้บริการตั้งแต่ ธ.ค. 2569"}'
```

```ts
const { data, error } = await tms.POST('/v1/maintenance-plans/{id}/deactivate', {
  params: { path: { id: "…" } },
  body: {
    "reason": "เลิกใช้บริการตั้งแต่ ธ.ค. 2569"
  },
});
```

## POST /v1/maintenance-plans/{id}/activate {#post-maintenance-plans-id-activate}

`POST /v1/maintenance-plans/{id}/activate`

scope: `work-orders:write` · operationId: `MaintenancePlans_activate`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag จาก GET — ไม่ตรง → 412 |

**Request body** `MasterOptionalReasonDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `reason` |   | `string` | ยาว ≤ 500 |   |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `MaintenancePlanDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `412` | If-Match ไม่ตรงกับ version ปัจจุบัน (ETag จาก GET) — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/maintenance-plans/<id>/activate" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
const { data, error } = await tms.POST('/v1/maintenance-plans/{id}/activate', {
  params: { path: { id: "…" } },
  body: {},
});
```

## กำหนดครบ PM ทุกคัน × ทุกงานในแผนของประเภทรถนั้น (คำนวณตอนอ่าน) {#get-maintenance-schedules-due}

`GET /v1/maintenance-schedules/due`

scope: `work-orders:read` · operationId: `MaintenanceSchedules_due`

จากเลขไมล์จริง + กม./วัน เฉลี่ย 30 วัน · ครบกำหนด = เข้าช่วงเตือน (กม.ปัจจุบัน ≥ ครบ − เตือนกม. หรือ วันนี้ ≥ ครบ − เตือนวัน — FLT-060) · รถร่วม/ปลดระวางไม่มี PM

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `vehicleId` | query |   | `string` | รถ (`veh_…`) |
| `status` | query |   | `string` | คั่นด้วย, (OK, DUE_SOON, OVERDUE, SCHEDULED) |
| `withinDays` | query |   | `number` | เฉพาะรายการที่ครบกำหนดภายใน N วัน (รวมที่เกินกำหนดแล้ว) — ไม่ส่ง = ทั้งหมด |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `PmDueListDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`work-orders:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/maintenance-schedules/due" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/maintenance-schedules/due');
```

## Schema ของ response {#schemas}

### AuditPageDto {#schema-AuditPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<AuditEntryDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### MaintenancePlanDto {#schema-MaintenancePlanDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `mpl_…` |
| `name` | ใช่ | `string` |   |   |   |
| `vehicleType` | ใช่ | `MaintenancePlanVehicleTypeDto` | null ได้ | null = ทุกประเภท |   |
| `intervalKm` | ใช่ | `number` | null ได้ |   |   |
| `intervalDays` | ใช่ | `number` | null ได้ |   |   |
| `leadKm` | ใช่ | `number` |   |   |   |
| `leadDays` | ใช่ | `number` |   |   |   |
| `estimatedCost` | ใช่ | `string` | null ได้ |   |   |
| `sortOrder` | ใช่ | `number` |   |   |   |
| `status` | ใช่ | `string` | ค่า: `active`, `inactive` |   |   |
| `version` | ใช่ | `number` |   |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   |   |   |
| `updatedAt` | ใช่ | `string (date-time)` |   |   |   |

### MaintenancePlanListDto {#schema-MaintenancePlanListDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<MaintenancePlanDto>` |   |   |   |

### PmDueListDto {#schema-PmDueListDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `today` | ใช่ | `string (date)` |   | วันนี้ (เวลาไทย) ที่ใช้คำนวณ |   |
| `data` | ใช่ | `array<PmDueItemDto>` |   | เรียงวันครบกำหนดก่อน (ประมาณไม่ได้อยู่ท้าย) |   |
