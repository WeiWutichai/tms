# vendors

8 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`GET /v1/vendors`](#get-vendors) | `master:read` |
| [`POST /v1/vendors`](#post-vendors) | `master:write` |
| [`GET /v1/vendors/summary`](#get-vendors-summary) | `master:read` |
| [`GET /v1/vendors/{id}`](#get-vendors-id) | `master:read` |
| [`PATCH /v1/vendors/{id}`](#patch-vendors-id) | `master:write` |
| [`GET /v1/vendors/{id}/history`](#get-vendors-id-history) | `master:read` |
| [`POST /v1/vendors/{id}/deactivate`](#post-vendors-id-deactivate) | `master:write` |
| [`POST /v1/vendors/{id}/activate`](#post-vendors-id-activate) | `master:write` |

## GET /v1/vendors {#get-vendors}

`GET /v1/vendors`

scope: `master:read` · operationId: `Vendors_list`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน (ใช้กับ sort เดิมเท่านั้น) |
| `updatedAfter` | query |   | `string` | คืนเฉพาะแถวที่ updatedAt > ค่านี้ (incremental pull — ใช้คู่ includeDeleted=true เพื่อรับรายการที่ถูกลบ) |
| `sort` | query |   | `string` ค่า: `code`, `updatedAt`, `-updatedAt` | code = เรียงตามรหัส (ค่าเริ่มต้นของหน้าจอ) · updatedAt/-updatedAt สำหรับ sync |
| `fields` | query |   | `string` | รายชื่อ field คั่นด้วย, เช่น id,legalName |
| `q` | query |   | `string` | ค้นหา — รหัส ชื่อ เลขผู้เสียภาษี หรือ externalId (ไม่สนตัวพิมพ์) |
| `status` | query |   | `string` | คั่นด้วย, เช่น active,inactive |
| `externalId` | query |   | `string` | externalId ตรงตัว (ใช้ตรวจว่ามีในระบบแล้วหรือยัง) |
| `includeDeleted` | query |   | `string` | true = รวมรายการที่ถูกลบ (tombstone มี `deletedAt`) — ให้ระบบที่ดึงแบบ incremental รู้ว่ารายการถูกลบ |
| `kind` | query |   | `string` ค่า: `GARAGE`, `TYRE_SHOP`, `PARTS_SHOP`, `FUEL_STATION`, `INSURER`, `TOWING`, `OTHER` | มีประเภทนี้ |
| `workshop` | query |   | `string` | ผู้ขายที่เลือกเป็นอู่ของใบสั่งซ่อมได้ (อู่ / ร้านยาง / ร้านอะไหล่) — true = เฉพาะกลุ่มนี้ |
| `name` | query |   | `string` | ชื่อมีคำนี้ |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | เรียงตามรหัส · รวมที่ปิดใช้ (กรองด้วย status) | `VendorPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`master:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/vendors" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/vendors');
```

## เพิ่มผู้ขาย / อู่ซ่อม {#post-vendors}

`POST /v1/vendors`

scope: `master:write` · operationId: `Vendors_create`

ชื่อห้ามซ้ำ (ไม่สนตัวพิมพ์ → 409 `duplicate`) · เลขผู้เสียภาษี + สาขา ห้ามซ้ำ · รหัสไม่ส่ง = VEN-0001

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `Idempotency-Key` | header |   | `string` |   |

**Request body** `CreateVendorDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `taxId` |   | `string` | null ได้ | เลขผู้เสียภาษี 13 หลัก (ตรวจ check digit) — ไม่บังคับ | `0105548012345` |
| `branchCode` |   | `string` |   | รหัสสาขา 5 หลัก (00000 = สำนักงานใหญ่) — ใช้เมื่อมีเลขผู้เสียภาษี (ไม่ส่ง = 00000) | `00000` |
| `creditTermDays` |   | `number` | ≥ 0 · ≤ 180 | เครดิตเทอม (วัน) — 0 = เงินสด | `30` |
| `priceNote` |   | `string` | ยาว ≤ 300 · null ได้ | ราคาตกลง / หมายเหตุ (ต้นแบบ "ราคาประจำ") | `ค่าแรงเปลี่ยนชุดเกียร์ ฿6,500.00` |
| `name` | ใช่ | `string` | ยาว ≤ 200 |   | `อู่ ช.เจริญการช่าง` |
| `kinds` | ใช่ | `array<string>` |   | ประเภท ≥ 1: GARAGE อู่ · TYRE_SHOP ร้านยาง · PARTS_SHOP ร้านอะไหล่ · FUEL_STATION ปั๊ม · INSURER ประกัน · TOWING รถยก · OTHER อื่น ๆ | `["GARAGE"]` |
| `code` |   | `string` |   | รหัส (ไม่ส่ง = ระบบออกให้ VEN-0001) | `VEN-0001` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `VendorDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`master:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/vendors" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"branchCode":"00000","creditTermDays":30,"name":"อู่ ช.เจริญการช่าง","kinds":["GARAGE"],"code":"VEN-0001"}'
```

```ts
const { data, error } = await tms.POST('/v1/vendors', {
  body: {
    "branchCode": "00000",
    "creditTermDays": 30,
    "name": "อู่ ช.เจริญการช่าง",
    "kinds": [
      "GARAGE"
    ],
    "code": "VEN-0001"
  },
});
```

## GET /v1/vendors/summary {#get-vendors-summary}

`GET /v1/vendors/summary`

scope: `master:read` · operationId: `Vendors_summary`

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `VendorSummaryDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`master:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/vendors/summary" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/vendors/summary');
```

## GET /v1/vendors/{id} {#get-vendors-id}

`GET /v1/vendors/{id}`

scope: `master:read` · operationId: `Vendors_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `VendorDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`master:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/vendors/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/vendors/{id}', {
  params: { path: { id: "…" } },
});
```

## PATCH /v1/vendors/{id} {#patch-vendors-id}

`PATCH /v1/vendors/{id}`

scope: `master:write` · operationId: `Vendors_update`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `If-Match` | header |   | `string` | ETag จาก GET — ไม่ตรง → 412 |

**Request body** `UpdateVendorDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `taxId` |   | `string` | null ได้ | เลขผู้เสียภาษี 13 หลัก (ตรวจ check digit) — ไม่บังคับ | `0105548012345` |
| `branchCode` |   | `string` |   | รหัสสาขา 5 หลัก (00000 = สำนักงานใหญ่) — ใช้เมื่อมีเลขผู้เสียภาษี (ไม่ส่ง = 00000) | `00000` |
| `creditTermDays` |   | `number` | ≥ 0 · ≤ 180 | เครดิตเทอม (วัน) — 0 = เงินสด | `30` |
| `priceNote` |   | `string` | ยาว ≤ 300 · null ได้ | ราคาตกลง / หมายเหตุ (ต้นแบบ "ราคาประจำ") | `ค่าแรงเปลี่ยนชุดเกียร์ ฿6,500.00` |
| `name` |   | `string` | ยาว ≤ 200 |   |   |
| `kinds` |   | `array<string>` |   |   |   |
| `code` |   | `string` |   |   | `VEN-0001` |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `VendorDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`master:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `412` | If-Match ไม่ตรงกับ version ปัจจุบัน (ETag จาก GET) — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X PATCH "$TMS_BASE_URL/v1/vendors/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"branchCode":"00000","creditTermDays":30,"code":"VEN-0001"}'
```

```ts
const { data, error } = await tms.PATCH('/v1/vendors/{id}', {
  params: { path: { id: "…" } },
  body: {
    "branchCode": "00000",
    "creditTermDays": 30,
    "code": "VEN-0001"
  },
});
```

## GET /v1/vendors/{id}/history {#get-vendors-id-history}

`GET /v1/vendors/{id}/history`

scope: `master:read` · operationId: `Vendors_history`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |
| `limit` | query |   | `number` |   |
| `cursor` | query |   | `string` | ค่า nextCursor จากหน้าก่อน |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | ประวัติการแก้จาก audit log ใหม่สุดก่อน | `AuditPageDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`master:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/vendors/<id>/history" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/vendors/{id}/history', {
  params: { path: { id: "…" } },
});
```

## POST /v1/vendors/{id}/deactivate {#post-vendors-id-deactivate}

`POST /v1/vendors/{id}/deactivate`

scope: `master:write` · operationId: `Vendors_deactivate`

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
| `200` |   | `VendorDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`master:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `412` | If-Match ไม่ตรงกับ version ปัจจุบัน (ETag จาก GET) — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/vendors/<id>/deactivate" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"reason":"เลิกใช้บริการตั้งแต่ ธ.ค. 2569"}'
```

```ts
const { data, error } = await tms.POST('/v1/vendors/{id}/deactivate', {
  params: { path: { id: "…" } },
  body: {
    "reason": "เลิกใช้บริการตั้งแต่ ธ.ค. 2569"
  },
});
```

## POST /v1/vendors/{id}/activate {#post-vendors-id-activate}

`POST /v1/vendors/{id}/activate`

scope: `master:write` · operationId: `Vendors_activate`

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
| `200` |   | `VendorDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`master:write`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `412` | If-Match ไม่ตรงกับ version ปัจจุบัน (ETag จาก GET) — [precondition_failed](errors.md#precondition_failed) | `ProblemDto` |
| `422` | ข้อมูลไม่ถูกต้อง — `errors[]` รายช่อง (query/body) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/vendors/<id>/activate" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{}'
```

```ts
const { data, error } = await tms.POST('/v1/vendors/{id}/activate', {
  params: { path: { id: "…" } },
  body: {},
});
```

## Schema ของ response {#schemas}

### AuditPageDto {#schema-AuditPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<AuditEntryDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### VendorDto {#schema-VendorDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `ven_…` |
| `code` | ใช่ | `string` |   |   | `VEN-0001` |
| `name` | ใช่ | `string` |   |   |   |
| `taxId` | ใช่ | `string` | null ได้ |   |   |
| `branchCode` | ใช่ | `string` | null ได้ |   |   |
| `kinds` | ใช่ | `array<string>` |   |   |   |
| `creditTermDays` | ใช่ | `number` |   | 0 = เงินสด |   |
| `priceNote` | ใช่ | `string` | null ได้ |   |   |
| `status` | ใช่ | `string` | ค่า: `active`, `inactive` |   |   |
| `stats` | ใช่ | `VendorStatsDto` |   |   |   |
| `version` | ใช่ | `number` |   |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   |   |   |
| `updatedAt` | ใช่ | `string (date-time)` |   |   |   |

### VendorPageDto {#schema-VendorPageDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `data` | ใช่ | `array<VendorDto>` |   |   |   |
| `nextCursor` | ใช่ | `string` | null ได้ |   |   |
| `hasMore` | ใช่ | `boolean` |   |   |   |

### VendorSummaryDto {#schema-VendorSummaryDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `total` | ใช่ | `number` |   | ผู้ขายทั้งหมด (รวมที่ปิดใช้ — ตรงกับรายการ) |   |
| `inactive` | ใช่ | `number` |   |   |   |
| `garagesAndTyre` | ใช่ | `number` |   | อู่และร้านยาง (ต้นแบบการ์ด "อู่และร้านยาง") |   |
| `byKind` | ใช่ | `VendorKindCountDto` |   | จำนวนต่อประเภท (ตัวนับแท็บ) |   |
| `purchaseYtd` | ใช่ | `string` |   | ยอดซื้อปีนี้รวมทุกผู้ขาย (ใบสั่งซ่อม + รับน้ำมันเข้าถัง) | `1286400.00` |
| `avgRating` | ใช่ | `number` | null ได้ | คะแนนเฉลี่ย — ยังไม่มี (null) |   |
