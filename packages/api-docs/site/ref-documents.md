# ไฟล์และเอกสาร (documents)

4 endpoint · ทุกคำขอส่ง `Authorization: Bearer <API key>` — ดู [ยืนยันตัวตน](authentication.md) และ [แนวทางการใช้ API](conventions.md)

| Endpoint | scope |
|---|---|
| [`POST /v1/documents`](#post-documents) | `documents:write` / `driver` |
| [`GET /v1/documents/{id}`](#get-documents-id) | `documents:read` |
| [`GET /v1/documents/{id}/content`](#get-documents-id-content) |   |
| [`PUT /v1/documents/{id}/content`](#put-documents-id-content) |   |

## POST /v1/documents {#post-documents}

`POST /v1/documents`

scope: `documents:write` หรือ `driver` · operationId: `Documents_create`

**Request body** `CreateDocumentDto`

| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `kind` | ใช่ | `string` | ค่า: `POD_PHOTO`, `POD_SIGNATURE`, `POD_FILE`, `SIGNATURE`, `LOGO`, `PDF`, `VEHICLE_DOC`, `RECEIPT`, `WHT_CERT`, `CONTRACT`, `IMPORT`, `OTHER`, `ISSUE_PHOTO`, `DVIR_PHOTO`, `ODOMETER_PHOTO` |   |   |
| `mime` | ใช่ | `string` | ค่า: `application/pdf`, `image/png`, `image/jpeg`, `image/webp`, `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`, `text/csv`, `image/svg+xml` | ชนิดที่จะอัปโหลด — server ตรวจกับเนื้อไฟล์จริง · kind `LOGO` = `image/png` ≤ 2 MB หรือ `image/svg+xml` ≤ 512 KB (SVG ใช้ได้กับ LOGO เท่านั้น และถูกล้าง script/event handler/อ้างของภายนอก/foreignObject ก่อนเก็บ) |   |
| `bytes` | ใช่ | `number` |   | ขนาดไฟล์ (byte) ไม่เกิน 10485760 | `182044` |
| `filename` |   | `string` |   |   | `pod-SO-2611-0001.jpg` |
| `clientDocumentId` |   | `string` |   | id ฝั่ง client (อุปกรณ์) — ส่งซ้ำได้ ไม่สร้างแถวใหม่ |   |
| `entityType` |   | `string` |   |   | `trip_stop` |
| `exif` |   | `DocumentExifDto` |   | P2D- **token แอปคนขับเท่านั้น** (อื่น ๆ ไม่มีผล) — EXIF ของรูป (เวลาถ่าย/พิกัด) เก็บใน metadata ของไฟล์ · ตัวไฟล์ไม่ถูกแก้ (EXIF ในไฟล์คงอยู่) |   |
| `exif.takenAt` |   | `string (date-time)` | null ได้ | DateTimeOriginal ของรูป (เวลาเครื่อง) | `2026-12-01T09:14:05+07:00` |
| `exif.lat` |   | `number` | ≥ -90 · ≤ 90 · null ได้ |   |   |
| `exif.lng` |   | `number` | ≥ -180 · ≤ 180 · null ได้ |   |   |
| `clientEventId` |   | `string (uuid)` |   | P2D- **token แอปคนขับเท่านั้น** (อื่น ๆ ไม่มีผล · บังคับสำหรับ `POD_PHOTO`/`POD_SIGNATURE`): `clientEventId` ของ event (หรือเลขไมล์ปิดเที่ยว) ที่ไฟล์นี้เป็นหลักฐาน — ต้องเป็นของคนขับคนนี้และ sync แล้ว (ไฟล์ส่งหลัง event เสมอ) ไม่ใช่ = 404 · หลักฐานส่ง (`pods[]`) อ้างไฟล์ด้วย `clientDocumentId` (UUID) ได้ก่อนไฟล์มา |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `201` |   | `DocumentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`documents:write` / `driver` — มีตัวใดตัวหนึ่งก็พอ) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `409` | `clientDocumentId` นี้ถูกใช้แล้ว (คนอื่น/ชนิดอื่น/ขนาดอื่น) — [duplicate](errors.md#duplicate) | `ProblemDto` |
| `422` | ชนิด/ขนาดไม่ถูกต้อง — `errors[]` รายช่อง — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X POST "$TMS_BASE_URL/v1/documents" \
  -H "Authorization: Bearer $TMS_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"kind":"POD_PHOTO","mime":"application/pdf","bytes":182044,"filename":"pod-SO-2611-0001.jpg","entityType":"trip_stop"}'
```

```ts
const { data, error } = await tms.POST('/v1/documents', {
  body: {
    "kind": "POD_PHOTO",
    "mime": "application/pdf",
    "bytes": 182044,
    "filename": "pod-SO-2611-0001.jpg",
    "entityType": "trip_stop"
  },
});
```

## GET /v1/documents/{id} {#get-documents-id}

`GET /v1/documents/{id}`

scope: `documents:read` · operationId: `Documents_get`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | ไฟล์ส่งออก (EXPORT) เห็นเฉพาะผู้สั่ง · ไฟล์นำเข้า (IMPORT) เห็นเฉพาะผู้อัปโหลด (API key เห็นเฉพาะไฟล์ที่ key นั้นอัปโหลด) หรือผู้ใช้ที่มีสิทธิ์จัดการการนำเข้าทุกชนิดที่ใช้ไฟล์นั้น; การเข้าใช้งานแทนไม่เห็น; `downloadUrl` ของไฟล์นำเข้าหมดอายุ 60 วินาที · ไฟล์ของเอกสารการเงิน (ใบแจ้งหนี้/ใบวางบิล/การรับชำระ → `invoices:read` · ใบสรุปจ่ายผู้รับเหมา → `settlements:read` · เงินทดรอง → `cash-advances:read` · บันทึกน้ำมัน → `fuel-logs:read` · เอกสารจากผู้ให้บริการระบบ → `billing:read` · 50 ทวิ → `invoices:read` หรือ `settlements:read`) ต้องมีสิทธิ์อ่านของโมดูลนั้นด้วย — ไม่มีสิทธิ์ = 404 | `DocumentDto` |
| `401` | ไม่มี/ผิด credential (Bearer JWT, `tk_live_…` / `tk_test_…`) — key ถูกเพิกถอน = `key_revoked`, หมดอายุ = `key_expired` — [unauthorized](errors.md#unauthorized) | `ProblemDto` |
| `403` | ไม่มีสิทธิ์ (`documents:read`) — [permission_denied](errors.md#permission_denied) | `ProblemDto` |
| `404` | ไม่พบ (รวมข้อมูลของบริษัทอื่น — ไม่บอกว่ามีอยู่) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/documents/<id>" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/documents/{id}', {
  params: { path: { id: "…" } },
});
```

## GET /v1/documents/{id}/content {#get-documents-id-content}

`GET /v1/documents/{id}/content`

scope: — · operationId: `Documents_download`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` | เนื้อไฟล์ (Content-Type ตามไฟล์, attachment, no-store) |   |
| `404` | ลายเซ็นของ URL ผิด/หมดอายุ หรือไม่พบไฟล์ (ผิดเกิน 30 ครั้ง/นาที/IP → 429) — [not_found](errors.md#not_found) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X GET "$TMS_BASE_URL/v1/documents/<id>/content" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.GET('/v1/documents/{id}/content', {
  params: { path: { id: "…" } },
});
```

## PUT /v1/documents/{id}/content {#put-documents-id-content}

`PUT /v1/documents/{id}/content`

scope: — · operationId: `Documents_upload`

**Parameters**

| ชื่อ | อยู่ที่ | บังคับ | ชนิด | คำอธิบาย |
|---|---|---|---|---|
| `id` | path | ใช่ | `string` |   |

**Responses**

| สถานะ | ความหมาย | body |
|---|---|---|
| `200` |   | `DocumentDto` |
| `404` | ลายเซ็นของ URL ผิด/หมดอายุ หรือไม่พบไฟล์ (ผิดเกิน 30 ครั้ง/นาที/IP → 429) — [not_found](errors.md#not_found) | `ProblemDto` |
| `409` | อัปโหลดแล้ว (ไฟล์เขียนครั้งเดียว) — [invalid_state_transition](errors.md#invalid_state_transition) | `ProblemDto` |
| `422` | ไฟล์ว่าง / ใหญ่กว่าที่จองไว้ / เนื้อไฟล์ไม่ตรงชนิดที่ประกาศ · `svg_unsafe` = SVG ของโลโก้ล้างไม่ได้ (ไม่ใช่ SVG) — [validation_failed](errors.md#validation_failed) | `ProblemDto` |
| `429` | rate_limited — เรียกถี่เกินเพดาน (problem+json มี `scope`: tenant \| key \| user \| endpoint \| ip \| link และ `retryAfter`) รอตาม Retry-After | `ProblemDto` |

**ตัวอย่าง**

```bash
curl -sS -X PUT "$TMS_BASE_URL/v1/documents/<id>/content" \
  -H "Authorization: Bearer $TMS_API_KEY"
```

```ts
const { data, error } = await tms.PUT('/v1/documents/{id}/content', {
  params: { path: { id: "…" } },
});
```

## Schema ของ response {#schemas}

### DocumentDto {#schema-DocumentDto}



| ฟิลด์ | บังคับ | ชนิด | กฎ | คำอธิบาย | ตัวอย่าง |
|---|---|---|---|---|---|
| `id` | ใช่ | `string` |   |   | `doc_…` |
| `status` | ใช่ | `string` | ค่า: `pending`, `ready`, `purged` | purged = ไฟล์ถูกลบตามระยะเก็บ — ดาวน์โหลดไม่ได้ (404) |   |
| `kind` | ใช่ | `string` |   |   |   |
| `mime` | ใช่ | `string` |   |   |   |
| `bytes` | ใช่ | `number` |   |   |   |
| `filename` | ใช่ | `string` | null ได้ |   |   |
| `sha256` | ใช่ | `string` | null ได้ |   |   |
| `createdAt` | ใช่ | `string (date-time)` |   |   |   |
| `uploadUrl` |   | `string` |   | สถานะ pending: PUT เนื้อไฟล์ไปที่นี่ (หมดอายุ 15 นาที) |   |
| `downloadUrl` |   | `string` |   | สถานะ ready: ลิงก์ดาวน์โหลด (หมดอายุ 5 นาที · ไฟล์นำเข้า IMPORT 60 วินาที) |   |
| `urlExpiresAt` |   | `string (date-time)` |   |   |   |
